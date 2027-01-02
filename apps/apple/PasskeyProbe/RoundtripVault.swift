#if PROBE_ROUNDTRIP
import AuthenticationServices
import CryptoKit
import LocalAuthentication
import Security

// Both signed targets use this device-only Keychain group. The recovery
// build stores a protected fixture unlock secret and encrypted transport data.
enum RoundtripVault {
    enum Failure: LocalizedError {
        case invalid, existing, unavailable
        case keychain(OSStatus)
        var errorDescription: String? {
            switch self {
            case .invalid: "This request does not match the test credential."
            case .existing: "Remove the previous test credential in Orumai Probe before registering again."
            case .unavailable: "The test vault is unavailable. Check the signed app and AutoFill settings."
            case .keychain(let status): "The test Keychain operation failed (\(status))."
            }
        }
    }

    #if PROBE_DEVICE_OWNER
    static let policy = LAPolicy.deviceOwnerAuthentication
    static let protection = SecAccessControlCreateFlags.userPresence
    static let verification = "Mac authentication"
    #else
    static let policy = LAPolicy.deviceOwnerAuthenticationWithBiometrics
    static let protection = SecAccessControlCreateFlags.biometryCurrentSet
    static let verification = "Touch ID"
    #endif

    enum Slot: String, CaseIterable {
        case local = "v1"
        case setup, pending, restored
    }

    static func item(_ slot: Slot) throws -> [String: Any] {
        guard let task = SecTaskCreateFromSelf(nil),
            let groups = SecTaskCopyValueForEntitlement(task, "keychain-access-groups" as CFString, nil)
                as? [String],
            let group = groups.first(where: { $0.hasSuffix(".app.orumai.PasskeyProbe.roundtrip") })
        else { throw Failure.unavailable }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false,
            kSecAttrAccessGroup as String: group,
            kSecAttrService as String: "app.orumai.PasskeyProbe.roundtrip." + slot.rawValue,
            kSecAttrAccount as String: ProbeAuthenticator.username,
        ]
    }

    static func identity(_ id: Data) -> ASPasskeyCredentialIdentity {
        ASPasskeyCredentialIdentity(
            relyingPartyIdentifier: ProbeAuthenticator.domain, userName: ProbeAuthenticator.username,
            credentialID: id, userHandle: ProbeAuthenticator.userHandle, recordIdentifier: "roundtrip-v1"
        )
    }

    static func contains(_ slot: Slot) throws -> Bool {
        var query = try item(slot)
        query[kSecReturnAttributes as String] = true
        let context = LAContext()
        context.interactionNotAllowed = true
        query[kSecUseAuthenticationContext as String] = context
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        // A protected record can require user presence even for attribute reads.
        if status == errSecItemNotFound { return false }
        if status == errSecInteractionNotAllowed || status == errSecSuccess { return true }
        throw Failure.keychain(status)
    }

    static func protect(_ bytes: Data, slot: Slot, context: LAContext? = nil) throws {
        guard
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, protection, nil
            )
        else { throw Failure.unavailable }
        var query = try item(slot)
        query[kSecAttrLabel as String] = "Orumai disposable passkey"
        query[kSecAttrAccessControl as String] = access
        query[kSecUseAuthenticationContext as String] = context
        query[kSecValueData as String] = bytes
        let status = SecItemAdd(query as CFDictionary, nil)
        if status == errSecDuplicateItem { throw Failure.existing }
        guard status == errSecSuccess else { throw Failure.keychain(status) }
    }

    static func read(_ slot: Slot, context: LAContext? = nil) throws -> Data? {
        var query = try item(slot)
        query[kSecReturnData as String] = true
        query[kSecUseAuthenticationContext as String] = context
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw Failure.keychain(status) }
        guard let bytes = result as? Data else { throw Failure.invalid }
        return bytes
    }

    static func hasKey() throws -> Bool {
        #if PROBE_VAULT_SYNC
        return try contains(.restored)
        #else
        return try contains(.local)
        #endif
    }

    @MainActor static func save(_ key: P256.Signing.PrivateKey, id: Data, context: LAContext) async throws {
        guard ProbeAuthenticator.isValidID(id) else { throw Failure.invalid }
        #if PROBE_VAULT_SYNC
        try await ProbeVaultSync.save(key: key, id: id, context: context)
        #else
        try protect(id + key.rawRepresentation, slot: .local, context: context)
        #endif
    }

    static func unlock(context: LAContext) throws -> (Data, P256.Signing.PrivateKey) {
        #if PROBE_VAULT_SYNC
        return try ProbeVaultSync.recover(context: context)
        #else
        guard let bytes = try read(.local, context: context), bytes.count == 64 else { throw Failure.invalid }
        let id = Data(bytes.prefix(32))
        guard ProbeAuthenticator.isValidID(id) else { throw Failure.invalid }
        return (id, try P256.Signing.PrivateKey(rawRepresentation: bytes.suffix(32)))
        #endif
    }

    static func delete(_ slot: Slot) throws {
        let status = SecItemDelete(try item(slot) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.keychain(status) }
    }

    static func deleteKey() throws {
        #if PROBE_VAULT_SYNC
        for slot in ProbeVaultSync.slots { try delete(slot) }
        #else
        try delete(.local)
        #endif
    }

    static func remove() async throws {
        let store = ASCredentialIdentityStore.shared
        let state = await store.state()
        // The only provider storage in this bundle is the single fixture identity.
        // Never read the private key to find the ID during cleanup.
        if state.isEnabled {
            let entries = await store.credentialIdentities() as NSArray
            guard entries.count <= 1 else { throw Failure.invalid }
            if entries.count == 1 { try await store.removeAllCredentialIdentities() }
        }
        try deleteKey()
    }
}
#endif
