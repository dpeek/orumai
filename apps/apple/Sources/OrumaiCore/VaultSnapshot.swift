import CommonCrypto
import CryptoKit
import Foundation
import Security

public enum VaultError: Error, Equatable, Sendable {
    case invalidSnapshot, invalidPassword, invalidItem
}

/// A display index only. The server supplies the flags and IDs separately from
/// the authenticated name. They cannot authorize access to credential fields.
public struct VaultEntry: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let type: Int
    public let requiresMasterPassword: Bool
    public let archived: Bool
}

/// The encrypted portion of /api/vault/items needed to list non-trashed items.
/// Keep credentials encrypted even while listing the titles.
public struct VaultSnapshot: Sendable {
    public let keyId: String
    public var itemCount: Int { items.count }
    /// Rewrapping changes this version even when the account retains its vault key.
    public var unlockVersion: Data {
        var digest = SHA256()
        digest.update(data: wrappedKey.mac)
        digest.update(data: Data(keyId.utf8))
        digest.update(data: Data(salt.utf8))
        return Data(digest.finalize())
    }

    private let salt: String
    private let wrappedKey: EncryptedValue
    let items: [Item]

    private struct Payload: Decodable {
        let keyId: String
        let kdfSalt: String
        let kdfIterations: Int
        let wrappedKey: EncryptedValue
        let items: [Item]
    }

    struct Item: Decodable, Sendable {
        let id: String
        let type: Int
        let requiresMasterPassword: Bool
        let archivedAt: ArchiveDate
        let wrappedKey: EncryptedValue
        let name: EncryptedValue
        let details: Details?

        // archivedAt must be present and either null or a non-negative timestamp.
        struct ArchiveDate: Decodable, Sendable {
            let archived: Bool

            init(from decoder: Decoder) throws {
                let value = try decoder.singleValueContainer()
                archived = !value.decodeNil()
                if archived, try value.decode(Int.self) < 0 { throw VaultError.invalidItem }
            }
        }

        struct Details: Decodable, Sendable {
            let credentials: EncryptedLogin?
            let reprompt: Int?
        }

        var protected: Bool { requiresMasterPassword || (details?.reprompt ?? 0) != 0 }

        func open(using userKey: VaultKey) throws -> VaultKey {
            guard var raw = userKey.decrypt(wrappedKey) else { throw VaultError.invalidItem }
            defer { raw.resetBytes(in: raw.indices) }
            guard let key = VaultKey(raw) else { throw VaultError.invalidItem }
            return key
        }
    }

    public init(data: Data) throws {
        guard let payload = try? JSONDecoder().decode(Payload.self, from: data),
            payload.kdfIterations == VaultKey.iterations,
            (1...320).contains(payload.kdfSalt.utf16.count),
            payload.keyId.utf8.count == 32,
            payload.keyId.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
            payload.wrappedKey.isWrappedKey
        else { throw VaultError.invalidSnapshot }

        var seen = Set<UUID>()
        for item in payload.items {
            guard let id = UUID(uuidString: item.id), seen.insert(id).inserted,
                (1...8).contains(item.type), item.wrappedKey.isWrappedKey
            else { throw VaultError.invalidItem }
        }
        keyId = payload.keyId
        salt = payload.kdfSalt
        wrappedKey = payload.wrappedKey
        items = payload.items
    }

    /// The PBKDF2 output can unlock this vault. Keep it under device protection
    /// and discard it when the vault session ends.
    public func unlockKey(password: String) throws -> Data {
        try Task.checkCancellation()
        var prk = try VaultKey.derive(password: password, salt: salt)
        do {
            _ = try userKey(prk)
            return prk
        } catch {
            prk.resetBytes(in: prk.indices)
            throw error
        }
    }

    func userKey(_ prk: Data) throws -> VaultKey {
        try Task.checkCancellation()
        let master = try VaultKey(prk: prk)
        guard var bytes = master.decrypt(wrappedKey) else { throw VaultError.invalidPassword }
        defer { bytes.resetBytes(in: bytes.indices) }
        guard let key = VaultKey(bytes), Self.thumbprint(bytes) == keyId else {
            throw VaultError.invalidSnapshot
        }
        return key
    }

    /// Run off the main actor. Only decrypt titles for the display index.
    public func unlock(password: String) throws -> [VaultEntry] {
        try Task.checkCancellation()
        var key = try VaultKey.derive(password: password, salt: salt)
        defer { key.resetBytes(in: key.indices) }
        return try unlock(key: key)
    }

    public func unlock(key: Data) throws -> [VaultEntry] {
        let user = try userKey(key)
        return try items.map { item in
            try Task.checkCancellation()
            let itemKey = try item.open(using: user)
            return VaultEntry(
                id: item.id, name: try itemKey.text(item.name), type: item.type,
                requiresMasterPassword: item.protected, archived: item.archivedAt.archived)
        }
    }

    private static func thumbprint(_ bytes: Data) -> String {
        // Same canonical CBOR prefix as createVaultSetup in packages/core/src/vault-crypto.ts.
        var digest = SHA256()
        digest.update(data: Data([0xa2, 0x01, 0x04, 0x20, 0x58, 0x40]))
        digest.update(data: bytes)
        return digest.finalize().prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

/// Orumai's Bitwarden-compatible type-2 encrypted strings.
struct EncryptedValue: Decodable, Sendable {
    let iv: Data
    let ciphertext: Data
    let mac: Data

    // A wrapped 64-byte key has one complete PKCS#7 padding block.
    var isWrappedKey: Bool { ciphertext.count == 64 + kCCBlockSizeAES128 }

    init(from decoder: Decoder) throws {
        let string = try decoder.singleValueContainer().decode(String.self)
        guard string.utf8.count <= 128 * 1024, string.hasPrefix("2.") else {
            throw VaultError.invalidSnapshot
        }
        let fields = string.dropFirst(2).split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
        func decode(_ field: Substring) throws -> Data {
            guard let bytes = Data(base64Encoded: String(field)), bytes.base64EncodedString() == field else {
                throw VaultError.invalidSnapshot
            }
            return bytes
        }
        guard fields.count == 3 else { throw VaultError.invalidSnapshot }
        iv = try decode(fields[0])
        ciphertext = try decode(fields[1])
        mac = try decode(fields[2])
        guard iv.count == kCCBlockSizeAES128, !ciphertext.isEmpty,
            ciphertext.count.isMultiple(of: kCCBlockSizeAES128), mac.count == SHA256.byteCount
        else { throw VaultError.invalidSnapshot }
    }
}

struct VaultKey {
    static let iterations = 600_000
    private let encryption: SymmetricKey
    private let authentication: SymmetricKey

    init?(_ bytes: Data) {
        guard bytes.count == 64 else { return nil }
        encryption = SymmetricKey(data: bytes.prefix(32))
        authentication = SymmetricKey(data: bytes.suffix(32))
    }

    static func derive(password: String, salt: String) throws -> Data {
        guard (1...1024).contains(password.utf16.count) else { throw VaultError.invalidPassword }
        let saltBytes = Array(salt.utf8)
        var bytes = [UInt8](repeating: 0, count: 32)
        defer { _ = bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) } }
        let status = password.withCString {
            CCKeyDerivationPBKDF(
                CCPBKDFAlgorithm(kCCPBKDF2), $0, password.utf8.count, saltBytes, saltBytes.count,
                CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(Self.iterations), &bytes, 32)
        }
        guard status == kCCSuccess else { throw VaultError.invalidSnapshot }
        return Data(bytes)
    }

    init(prk bytes: Data) throws {
        guard bytes.count == 32 else { throw VaultError.invalidPassword }
        // PBKDF2 already produced the PRK. The web client expands it twice.
        let prk = SymmetricKey(data: bytes)
        encryption = HKDF<SHA256>.expand(pseudoRandomKey: prk, info: Data("enc".utf8), outputByteCount: 32)
        authentication = HKDF<SHA256>.expand(
            pseudoRandomKey: prk, info: Data("mac".utf8), outputByteCount: 32)
    }

    func text(_ value: EncryptedValue) throws -> String {
        guard var bytes = decrypt(value) else { throw VaultError.invalidItem }
        defer { bytes.resetBytes(in: bytes.indices) }
        guard let result = String(data: bytes, encoding: .utf8) else { throw VaultError.invalidItem }
        return result
    }

    func authenticates(_ value: EncryptedValue) -> Bool {
        HMAC<SHA256>.isValidAuthenticationCode(
            value.mac, authenticating: value.iv + value.ciphertext, using: authentication)
    }

    func decrypt(_ value: EncryptedValue) -> Data? {
        guard authenticates(value) else { return nil }
        return try? aes(CCOperation(kCCDecrypt), input: value.ciphertext, iv: value.iv)
    }

    func seal(_ text: String) throws -> String {
        var bytes = Data(text.utf8)
        defer { bytes.resetBytes(in: bytes.indices) }
        return try wrap(bytes)
    }

    func wrap(_ bytes: Data) throws -> String {
        let iv = try Self.randomBytes(kCCBlockSizeAES128)
        let ciphertext = try aes(CCOperation(kCCEncrypt), input: bytes, iv: iv)
        let mac = HMAC<SHA256>.authenticationCode(for: iv + ciphertext, using: authentication)
        return "2." + [iv, ciphertext, Data(mac)].map { $0.base64EncodedString() }.joined(separator: "|")
    }

    static func randomBytes(_ count: Int) throws -> Data {
        var data = Data(count: count)
        try data.withUnsafeMutableBytes { buffer in
            guard let address = buffer.baseAddress,
                SecRandomCopyBytes(kSecRandomDefault, count, address) == errSecSuccess
            else { throw VaultError.invalidItem }
        }
        return data
    }

    private func aes(_ operation: CCOperation, input: Data, iv: Data) throws -> Data {
        var output = Data(count: input.count + kCCBlockSizeAES128)
        var written = 0
        let status = encryption.withUnsafeBytes { key in
            iv.withUnsafeBytes { iv in
                input.withUnsafeBytes { source in
                    output.withUnsafeMutableBytes { target in
                        CCCrypt(
                            operation, CCAlgorithm(kCCAlgorithmAES),
                            CCOptions(kCCOptionPKCS7Padding),
                            key.baseAddress, key.count, iv.baseAddress, source.baseAddress,
                            source.count, target.baseAddress, target.count, &written)
                    }
                }
            }
        }
        guard status == kCCSuccess else {
            output.resetBytes(in: output.indices)
            throw VaultError.invalidItem
        }
        output.count = written
        return output
    }
}
