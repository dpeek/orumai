import CommonCrypto
import CryptoKit
import Foundation
import Security

// The disposable fixture's subset of /api/vault/items. No Keychain, network
// or provider access. Only Orumai's own test login may be sealed or recovered.
enum ProbeVaultCodec {
    enum Failure: Error {
        case invalidVault, invalidItem, authentication, crypto
    }

    struct Snapshot: Codable, Sendable {
        let keyId: String
        let kdfSalt: String
        let kdfIterations: Int
        let wrappedKey: String
        let items: [Item]
    }

    struct Item: Codable, Sendable {
        let keyId: String?  // Sent on create. On read the key ID is on the snapshot.
        let type: Int
        let name: String
        let wrappedKey: String
        let details: Details

        struct Details: Codable, Sendable {
            let credentials: Credentials
        }

        struct Credentials: Codable, Sendable {
            let username: String
            let uris: [Website]
            let fido2Credentials: [[String: String]]
        }

        struct Website: Codable, Sendable {
            let uri: String
            let uriChecksum: String
            let match: Int
        }
    }

    private static let title = "Orumai Probe"
    private static let website = "https://" + ProbeAuthenticator.domain
    private static let checksum = Data(SHA256.hash(data: Data(website.utf8))).base64EncodedString()
    private static let metadata = [
        "keyType": "public-key", "keyAlgorithm": "ECDSA", "keyCurve": "P-256",
        "rpId": ProbeAuthenticator.domain, "rpName": title, "userName": ProbeAuthenticator.username,
        "userHandle": base64url(ProbeAuthenticator.userHandle), "userDisplayName": title,
        "discoverable": "true", "counter": "0",
    ]

    static func seal(
        id: Data, privateKey: P256.Signing.PrivateKey, password: String, snapshot: Snapshot
    ) throws -> Item {
        guard snapshot.items.isEmpty, ProbeAuthenticator.isValidID(id) else { throw Failure.invalidItem }
        let vaultKey = try unlock(password, snapshot)
        var bytes = try randomBytes(64)
        defer { bytes.resetBytes(in: bytes.indices) }
        let key = try Key(bytes)
        var credential = try metadata.mapValues(key.encrypt)
        credential["credentialId"] = try key.encrypt("b64." + base64url(id))
        // CryptoKit serializes this P-256 private key as PKCS#8 DER.
        credential["keyValue"] = try key.encrypt(base64url(privateKey.derRepresentation))
        credential["creationDate"] = Date().ISO8601Format()
        let uri = try Item.Website(uri: key.encrypt(website), uriChecksum: key.encrypt(checksum), match: 1)
        let login = try Item.Credentials(
            username: key.encrypt(ProbeAuthenticator.username), uris: [uri], fido2Credentials: [credential])
        return try Item(
            keyId: snapshot.keyId, type: 1, name: key.encrypt(title),
            wrappedKey: vaultKey.wrap(bytes), details: .init(credentials: login))
    }

    static func recover(
        password: String, snapshot: Snapshot
    ) throws -> (id: Data, privateKey: P256.Signing.PrivateKey) {
        guard snapshot.items.count == 1, let item = snapshot.items.first, item.type == 1,
            item.keyId == nil || item.keyId == snapshot.keyId
        else { throw Failure.invalidItem }
        let vaultKey = try unlock(password, snapshot)
        var bytes = try vaultKey.unwrap(item.wrappedKey)
        defer { bytes.resetBytes(in: bytes.indices) }
        let key = try Key(bytes)
        let login = item.details.credentials
        guard try key.decrypt(item.name) == title,
            try key.decrypt(login.username) == ProbeAuthenticator.username,
            login.uris.count == 1, let uri = login.uris.first, uri.match == 1,
            try key.decrypt(uri.uri) == website, try key.decrypt(uri.uriChecksum) == checksum,
            login.fido2Credentials.count == 1, let credential = login.fido2Credentials.first,
            credential.count == metadata.count + 3, credential["creationDate"] != nil,
            let encryptedID = credential["credentialId"], let encryptedKey = credential["keyValue"]
        else { throw Failure.invalidItem }
        for (field, expected) in metadata {
            guard let value = credential[field], try key.decrypt(value) == expected else {
                throw Failure.invalidItem
            }
        }
        let encodedID = try key.decrypt(encryptedID)
        guard encodedID.hasPrefix("b64.") else { throw Failure.invalidItem }
        let id = try decodeURL(String(encodedID.dropFirst(4)))
        guard ProbeAuthenticator.isValidID(id) else { throw Failure.invalidItem }
        var der = try decodeURL(key.decrypt(encryptedKey))
        defer { der.resetBytes(in: der.indices) }
        return (id, try P256.Signing.PrivateKey(derRepresentation: der))
    }

    private static func base64url(_ bytes: Data) -> String {
        bytes.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static func decodeURL(_ value: String) throws -> Data {
        let encoded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let padding = String(repeating: "=", count: (4 - encoded.utf8.count % 4) % 4)
        guard let data = Data(base64Encoded: encoded + padding), base64url(data) == value else {
            throw Failure.invalidItem
        }
        return data
    }

    private static func randomBytes(_ count: Int) throws -> Data {
        var bytes = Data(count: count)
        try bytes.withUnsafeMutableBytes { buffer in
            guard let destination = buffer.baseAddress,
                SecRandomCopyBytes(kSecRandomDefault, count, destination) == errSecSuccess
            else { throw Failure.crypto }
        }
        return bytes
    }

    // Matches packages/core/src/vault-crypto.ts. The PBKDF2 output is already
    // the HKDF PRK. Expand each label separately without a second extract.
    private static func unlock(_ password: String, _ snapshot: Snapshot) throws -> Key {
        guard snapshot.kdfSalt == "owner@oneapp.test", snapshot.kdfIterations == 600_000,
            !password.isEmpty
        else { throw Failure.invalidVault }
        let salt = Array(snapshot.kdfSalt.utf8)
        var derived = [UInt8](repeating: 0, count: 32)
        defer { _ = derived.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        let status = password.withCString {
            CCKeyDerivationPBKDF(
                CCPBKDFAlgorithm(kCCPBKDF2), $0, password.utf8.count, salt, salt.count,
                CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(snapshot.kdfIterations), &derived, 32)
        }
        guard status == kCCSuccess else { throw Failure.crypto }
        let master = Key(prk: SymmetricKey(data: derived))
        var bytes = try master.unwrap(snapshot.wrappedKey)
        defer { bytes.resetBytes(in: bytes.indices) }
        guard bytes.count == 64 else { throw Failure.invalidVault }
        // Key ID is the first 16 bytes of the SHA-256 COSE key thumbprint.
        var digest = SHA256()
        digest.update(data: Data([0xa2, 0x01, 0x04, 0x20, 0x58, 0x40]))
        digest.update(data: bytes)
        let keyId = digest.finalize().prefix(16).map { String(format: "%02x", $0) }.joined()
        guard snapshot.keyId == keyId else { throw Failure.invalidVault }
        return try Key(bytes)
    }

    // Bitwarden type 2. Authenticate the entire IV and ciphertext before
    // asking CommonCrypto to decrypt any bytes.
    private struct Key {
        let encryption: SymmetricKey
        let authentication: SymmetricKey

        init(_ bytes: Data) throws {
            guard bytes.count == 64 else { throw Failure.invalidVault }
            encryption = SymmetricKey(data: bytes.prefix(32))
            authentication = SymmetricKey(data: bytes.suffix(32))
        }

        init(prk: SymmetricKey) {
            func expand(_ label: String) -> SymmetricKey {
                HKDF<SHA256>.expand(pseudoRandomKey: prk, info: Data(label.utf8), outputByteCount: 32)
            }
            encryption = expand("enc")
            authentication = expand("mac")
        }

        func encrypt(_ value: String) throws -> String {
            var bytes = Data(value.utf8)
            defer { bytes.resetBytes(in: bytes.indices) }
            return try wrap(bytes)
        }

        func decrypt(_ value: String) throws -> String {
            var bytes = try unwrap(value)
            defer { bytes.resetBytes(in: bytes.indices) }
            guard let result = String(data: bytes, encoding: .utf8) else { throw Failure.invalidItem }
            return result
        }

        func wrap(_ bytes: Data) throws -> String {
            let iv = try randomBytes(kCCBlockSizeAES128)
            let ciphertext = try aes(CCOperation(kCCEncrypt), bytes, iv)
            let mac = HMAC<SHA256>.authenticationCode(for: iv + ciphertext, using: authentication)
            return "2." + [iv, ciphertext, Data(mac)].map { $0.base64EncodedString() }.joined(separator: "|")
        }

        func unwrap(_ value: String) throws -> Data {
            guard value.hasPrefix("2."), value.utf8.count <= 1024 else { throw Failure.invalidItem }
            let parts = value.dropFirst(2).split(separator: "|", omittingEmptySubsequences: false)
            guard parts.count == 3, let iv = Data(base64Encoded: String(parts[0])),
                let ciphertext = Data(base64Encoded: String(parts[1])),
                let mac = Data(base64Encoded: String(parts[2])), iv.count == kCCBlockSizeAES128,
                !ciphertext.isEmpty, ciphertext.count.isMultiple(of: kCCBlockSizeAES128), mac.count == 32,
                HMAC<SHA256>.isValidAuthenticationCode(
                    mac, authenticating: iv + ciphertext, using: authentication)
            else { throw Failure.authentication }
            return try aes(CCOperation(kCCDecrypt), ciphertext, iv)
        }

        private func aes(_ operation: CCOperation, _ input: Data, _ iv: Data) throws -> Data {
            let capacity = input.count + kCCBlockSizeAES128
            var output = Data(count: capacity)
            var written = 0
            let status = encryption.withUnsafeBytes { key in
                iv.withUnsafeBytes { vector in
                    input.withUnsafeBytes { source in
                        output.withUnsafeMutableBytes { target in
                            CCCrypt(
                                operation, CCAlgorithm(kCCAlgorithmAES), CCOptions(kCCOptionPKCS7Padding),
                                key.baseAddress, key.count, vector.baseAddress, source.baseAddress,
                                source.count,
                                target.baseAddress, capacity, &written)
                        }
                    }
                }
            }
            guard status == kCCSuccess else { throw Failure.crypto }
            output.count = written
            return output
        }
    }
}
