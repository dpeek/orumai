import CryptoKit
import Foundation
import LocalAuthentication
import Security

public enum DeviceMethod: String, Codable, Sendable {
    case touchID, faceID, macAuthentication

    public var title: String {
        switch self {
        case .touchID: "Touch ID"
        case .faceID: "Face ID"
        case .macAuthentication: "Mac authentication"
        }
    }

    fileprivate var policy: LAPolicy {
        self == .macAuthentication ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
    }
}

// The marker contains no unlock material. It lets the host invalidate a stale
// enrollment without asking for biometrics and fences concurrent extension use.
struct DeviceEnrollment: Codable, Equatable, Sendable {
    let id: UUID
    let method: DeviceMethod
    let autoFill: Bool
    let expiresAt: Date
    private let binding: Data
    private let version: Data

    init(method: DeviceMethod, autoFill: Bool, session: AccountSession, snapshot: VaultSnapshot) {
        id = UUID()
        self.method = method
        self.autoFill = autoFill
        expiresAt = session.expiresAt
        binding = Self.digest(session)
        version = snapshot.unlockVersion
    }

    func matches(_ session: AccountSession) -> Bool {
        expiresAt > Date() && session.expiresAt == expiresAt && binding == Self.digest(session)
    }

    func matches(_ session: AccountSession, _ snapshot: VaultSnapshot) -> Bool {
        matches(session) && version == snapshot.unlockVersion
    }

    private static func digest(_ session: AccountSession) -> Data {
        var hash = SHA256()
        hash.update(data: Data(session.cookieValue.utf8))
        hash.update(data: Data(session.accountID.utf8))
        hash.update(data: Data(session.origin.absoluteString.utf8))
        return Data(hash.finalize())
    }
}

struct DeviceSecret: Codable, Sendable {
    let enrollment: DeviceEnrollment
    let key: Data
    let session: AccountSession?

    init(enrollment: DeviceEnrollment, key: Data, session: AccountSession) {
        self.enrollment = enrollment
        self.key = key
        self.session = enrollment.autoFill ? session : nil
    }
}

enum DeviceAccessError: Error, Equatable {
    case unavailable, stale, disabled, unconfirmed
}

protocol DeviceUnlockStore: Sendable {
    var method: DeviceMethod? { get }
    func current() throws -> DeviceEnrollment?
    func enable(_ value: DeviceSecret) async throws
    func read(_ enrollment: DeviceEnrollment) async throws -> DeviceSecret
    func clear() throws
}

struct KeychainUnlock: DeviceUnlockStore {
    let group: String
    let service: String

    static var installed: Self? {
        guard let environment = AppleEnvironment.current,
            let group = Bundle.main.object(forInfoDictionaryKey: "OrumaiAccessGroup") as? String,
            environment.acceptsKeychainGroup(group)
        else { return nil }
        return Self(group: group, service: "app.orumai.device-unlock.v1")
    }

    var method: DeviceMethod? {
        let context = LAContext()
        if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) {
            switch context.biometryType {
            case .faceID: return .faceID
            case .touchID: return .touchID
            default: break
            }
        }
        #if os(macOS)
        if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) { return .macAuthentication }
        #endif
        return nil
    }

    private enum Slot: String { case marker, secret }

    private func query(_ slot: Slot) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false,
            kSecAttrAccessGroup as String: group,
            kSecAttrService as String: service,
            kSecAttrAccount as String: slot.rawValue,
        ]
    }

    func current() throws -> DeviceEnrollment? {
        var request = query(.marker)
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw DeviceAccessError.unavailable }
        return try JSONDecoder().decode(DeviceEnrollment.self, from: data)
    }

    // Use a fresh context for each operation. A failed biometric policy never
    // falls back to a weaker Keychain ACL.
    private func verify(_ method: DeviceMethod, reason: String) async throws -> LAContext {
        #if !os(macOS)
        guard method != .macAuthentication else { throw DeviceAccessError.disabled }
        #endif
        let context = LAContext()
        if method != .macAuthentication { context.localizedFallbackTitle = "" }
        do {
            try Task.checkCancellation()
            guard try await context.evaluatePolicy(method.policy, localizedReason: reason) else {
                throw DeviceAccessError.unavailable
            }
            try Task.checkCancellation()
            return context
        } catch {
            context.invalidate()
            throw error
        }
    }

    func enable(_ value: DeviceSecret) async throws {
        let enrollment = value.enrollment
        guard method == enrollment.method, enrollment.expiresAt > Date(), value.key.count == 32,
            enrollment.autoFill == (value.session != nil)
        else { throw DeviceAccessError.stale }
        let context = try await verify(
            enrollment.method,
            reason: enrollment.autoFill ? "Enable AutoFill for Orumai" : "Enable device unlock for Orumai")
        defer { context.invalidate() }
        let flags: SecAccessControlCreateFlags =
            enrollment.method == .macAuthentication
            ? .userPresence : .biometryCurrentSet
        #if os(iOS)
        let accessibility = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
        #else
        let accessibility = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        #endif
        guard let acl = SecAccessControlCreateWithFlags(nil, accessibility, flags, nil)
        else { throw DeviceAccessError.unavailable }
        var encoded = try JSONEncoder().encode(value)
        defer { encoded.resetBytes(in: encoded.indices) }
        var secret = query(.secret)
        secret[kSecAttrAccessControl as String] = acl
        secret[kSecUseAuthenticationContext as String] = context
        secret[kSecValueData as String] = encoded
        var marker = query(.marker)
        marker[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        marker[kSecValueData as String] = try JSONEncoder().encode(enrollment)
        try Task.checkCancellation()
        try clear()
        guard SecItemAdd(secret as CFDictionary, nil) == errSecSuccess else {
            throw DeviceAccessError.unavailable
        }
        guard SecItemAdd(marker as CFDictionary, nil) == errSecSuccess else {
            try clear()
            throw DeviceAccessError.unavailable
        }
    }

    func read(_ enrollment: DeviceEnrollment) async throws -> DeviceSecret {
        guard try current() == enrollment, enrollment.expiresAt > Date() else {
            throw DeviceAccessError.stale
        }
        let context = try await verify(enrollment.method, reason: "Unlock the Orumai vault")
        defer { context.invalidate() }
        var request = query(.secret)
        request[kSecUseAuthenticationContext as String] = context
        request[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { throw DeviceAccessError.stale }
        guard status == errSecSuccess, var data = result as? Data else { throw DeviceAccessError.unavailable }
        defer { data.resetBytes(in: data.indices) }
        let value = try JSONDecoder().decode(DeviceSecret.self, from: data)
        guard value.enrollment == enrollment, value.key.count == 32, try current() == enrollment,
            enrollment.expiresAt > Date()
        else { throw DeviceAccessError.stale }
        return value
    }

    func clear() throws {
        var failed = false
        for slot in [Slot.marker, .secret] {
            let status = SecItemDelete(query(slot) as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound { failed = true }
        }
        if failed { throw DeviceAccessError.unavailable }
    }
}
