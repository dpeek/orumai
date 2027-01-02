import CryptoKit
import Foundation

public enum VaultCredentialError: Error, Equatable, Sendable {
    case excluded
}

/// Metadata for an AutoFill suggestion. The provider must also match this
/// identity against the requesting service and its passkey allow list.
public struct VaultCredential: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case password
        case oneTimeCode
        case passkey(id: Data, userHandle: Data)
    }

    public let recordID: String
    public let domain: String
    public let username: String
    public let kind: Kind

    public var credentialID: Data? {
        guard case .passkey(let id, _) = kind else { return nil }
        return id
    }

    public var userHandle: Data? {
        guard case .passkey(_, let handle) = kind else { return nil }
        return handle
    }

    public init(recordID: String, domain: String, username: String, kind: Kind) {
        self.recordID = recordID
        self.domain = domain
        self.username = username
        self.kind = kind
    }

    public static func validDomain(_ domain: String) -> Bool {
        guard domain.utf8.count <= 253 else { return false }
        let labels = domain.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count > 1, let suffix = labels.last,
            suffix.utf8.allSatisfy({ (97...122).contains($0) })
        else { return false }
        return labels.allSatisfy { label in
            (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-"
                && label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        }
    }

    // Only HTTPS DNS names with the default port are representable by the
    // domain identity. Reject userinfo, escapes in the authority and IPs.
    static func loginDomain(_ address: String) -> String? {
        guard address.prefix(8).lowercased() == "https://", !address.contains("\\"),
            let url = URL(string: address, encodingInvalidCharacters: false),
            url.user == nil, url.password == nil, (url.port ?? 443) == 443,
            let host = url.host()?.lowercased(), Self.validDomain(host)
        else { return nil }
        let authority = address.dropFirst(8).prefix { !"/?#".contains($0) }
        guard authority.utf8.allSatisfy({ $0 < 128 }),
            authority.lowercased() == host || authority.lowercased() == host + ":443"
        else { return nil }
        return host
    }

    static func validUsername(_ name: String) -> Bool {
        (1...1024).contains(name.utf8.count) && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && name.rangeOfCharacter(from: .controlCharacters) == nil
            && !name.unicodeScalars.contains { $0.properties.isBidiControl }
    }
}

struct EncryptedLogin: Decodable, Sendable {
    let username: EncryptedValue?
    let password: EncryptedValue?
    let totp: EncryptedValue?
    let uris: [Website]?
    let fido2Credentials: [Passkey]?

    struct Website: Decodable, Sendable {
        let uri: EncryptedValue?
        let uriChecksum: EncryptedValue?
        let match: Int?

        func domain(key: VaultKey) throws -> String? {
            // Prefix and exact path constraints cannot be enforced by a DNS-only identity.
            guard match == nil || match == 0 || match == 1, let uri, let uriChecksum else { return nil }
            let address = try key.text(uri)
            let digest = Data(SHA256.hash(data: Data(address.utf8))).base64EncodedString()
            guard try key.text(uriChecksum) == digest else { return nil }
            return VaultCredential.loginDomain(address)
        }
    }

    struct Passkey: Decodable, Sendable {
        let credentialId: EncryptedValue
        let keyType: EncryptedValue
        let keyAlgorithm: EncryptedValue
        let keyCurve: EncryptedValue
        let keyValue: EncryptedValue
        let rpId: EncryptedValue
        let counter: EncryptedValue
        let discoverable: EncryptedValue
        let userHandle: EncryptedValue?
        let userName: EncryptedValue?

        func identifier(key: VaultKey) throws -> Data {
            let value = try key.text(credentialId)
            if value.hasPrefix("b64.") {
                return try Data.decodeURL(String(value.dropFirst(4)), maximum: 1023)
            }
            guard var uuid = UUID(uuidString: value)?.uuid else { throw VaultError.invalidItem }
            return withUnsafeBytes(of: &uuid) { Data($0) }
        }
    }
}

extension Data {
    var vaultBase64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func decodeURL(_ text: String, maximum: Int) throws -> Data {
        guard !text.isEmpty, text.utf8.count <= 2 * maximum else { throw VaultError.invalidItem }
        let base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - base64.utf8.count % 4) % 4)
        guard let bytes = Data(base64Encoded: base64 + padding), bytes.count <= maximum,
            bytes.vaultBase64URL == text
        else { throw VaultError.invalidItem }
        return bytes
    }
}

extension VaultSnapshot {
    /// Authenticate suggestions without opening passwords or private keys.
    private func visit(
        key: Data, accept: (VaultCredential, EncryptedValue, VaultKey) throws -> Void
    ) throws {
        let user = try userKey(key)
        var passkeys = Set<String>()
        for item in items {
            try Task.checkCancellation()
            guard item.type == 1, !item.archivedAt.archived, !item.protected,
                let login = item.details?.credentials
            else { continue }
            let itemKey = try item.open(using: user)
            guard itemKey.authenticates(item.name) else { throw VaultError.invalidItem }

            if login.password != nil || login.totp != nil {
                let username = try login.username.map(itemKey.text) ?? ""
                let validUser = VaultCredential.validUsername(username)
                var domains = Set<String>()
                for website in login.uris ?? [] {
                    guard let domain = try website.domain(key: itemKey),
                        domains.insert(domain).inserted
                    else { continue }
                    if validUser, let password = login.password, itemKey.authenticates(password) {
                        let identity = VaultCredential(
                            recordID: item.id + ":password:" + domain, domain: domain, username: username,
                            kind: .password)
                        try accept(identity, password, itemKey)
                    }
                    if let seed = login.totp, validUser || username.isEmpty {
                        // A code-only login may have no username. Keep its title out of the system index.
                        let identity = VaultCredential(
                            recordID: item.id + ":totp:" + domain, domain: domain,
                            username: username.isEmpty ? domain : username, kind: .oneTimeCode)
                        try accept(identity, seed, itemKey)
                    }
                }
            }

            for passkey in login.fido2Credentials ?? [] {
                // Legacy nonzero counters require an atomic counter update.
                guard let handle = passkey.userHandle, let name = passkey.userName,
                    try itemKey.text(passkey.keyType) == "public-key",
                    try itemKey.text(passkey.keyAlgorithm) == "ECDSA",
                    try itemKey.text(passkey.keyCurve) == "P-256",
                    try itemKey.text(passkey.counter) == "0",
                    try itemKey.text(passkey.discoverable) == "true",
                    itemKey.authenticates(passkey.keyValue)
                else { continue }
                let domain = try itemKey.text(passkey.rpId)
                let username = try itemKey.text(name)
                guard VaultCredential.validDomain(domain), VaultCredential.validUsername(username) else {
                    continue
                }
                let id = try passkey.identifier(key: itemKey)
                let userHandle = try Data.decodeURL(itemKey.text(handle), maximum: 64)
                let binding = domain + ":" + id.vaultBase64URL
                guard passkeys.insert(binding).inserted else { throw VaultError.invalidItem }
                let identity = VaultCredential(
                    recordID: item.id + ":passkey:"
                        + Data(SHA256.hash(data: Data(binding.utf8))).vaultBase64URL,
                    domain: domain, username: username, kind: .passkey(id: id, userHandle: userHandle))
                try accept(identity, passkey.keyValue, itemKey)
            }
        }
    }

    public func credentials(key: Data) throws -> [VaultCredential] {
        var result = [VaultCredential]()
        try visit(key: key) { identity, value, itemKey in
            if identity.kind == .oneTimeCode {
                // Don't offer unusable seeds or let a malformed seed hide a valid password.
                guard let seed = try? itemKey.text(value), TOTP(seed) != nil else { return }
            }
            result.append(identity)
        }
        return result
    }

    // Resolve again from current ciphertext to reject stale or substituted identities.
    private func secret(key: Data, credential: VaultCredential) throws -> String {
        var selected: (EncryptedValue, VaultKey)?
        try visit(key: key) { identity, value, itemKey in
            if identity == credential && identity.username.utf8.elementsEqual(credential.username.utf8) {
                guard selected == nil else { throw VaultError.invalidItem }
                selected = (value, itemKey)
            }
        }
        guard let (value, itemKey) = selected else { throw VaultError.invalidItem }
        return try itemKey.text(value)
    }

    public func password(key: Data, credential: VaultCredential) throws -> String {
        guard credential.kind == .password else { throw VaultError.invalidItem }
        let value = try secret(key: key, credential: credential)
        guard !value.isEmpty else { throw VaultError.invalidItem }
        return value
    }

    func totp(key: Data, credential: VaultCredential) throws -> TOTP {
        guard credential.kind == .oneTimeCode,
            let token = try TOTP(secret(key: key, credential: credential))
        else { throw VaultError.invalidItem }
        return token
    }

    func signingKey(key: Data, credential: VaultCredential) throws -> P256.Signing.PrivateKey {
        guard case .passkey = credential.kind else { throw VaultError.invalidItem }
        var der = try Data.decodeURL(secret(key: key, credential: credential), maximum: 512)
        defer { der.resetBytes(in: der.indices) }
        guard let privateKey = try? P256.Signing.PrivateKey(derRepresentation: der) else {
            throw VaultError.invalidItem
        }
        return privateKey
    }

    /// The caller verifies the user and checks the RP's allow list before signing.
    public func assertion(key: Data, credential: VaultCredential, clientDataHash: Data) throws
        -> (authenticatorData: Data, signature: Data)
    {
        guard clientDataHash.count == SHA256.byteCount else { throw VaultError.invalidItem }
        let privateKey = try signingKey(key: key, credential: credential)
        let data = Self.authenticatorData(domain: credential.domain, registration: false)
        let signature = try privateKey.signature(for: data + clientDataHash)
        return (data, signature.derRepresentation)
    }
}
