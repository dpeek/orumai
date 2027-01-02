import Foundation
import Security

/// Removal only. Never open the old native account or copy it into WebKit.
struct LegacyVaultCache: Sendable {
    private let file: URL
    private let account: String

    init(directory: URL? = nil, account: String = "device-cache") {
        let folder =
            directory
            ?? URL.applicationSupportDirectory.appendingPathComponent(
                Bundle.main.bundleIdentifier ?? "app.orumai", isDirectory: true
            ).appendingPathComponent("NativeVault", isDirectory: true)
        file = folder.appendingPathComponent("session-v1.bin")
        self.account = account
    }

    var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecUseDataProtectionKeychain as String: true,
            kSecAttrSynchronizable as String: false,
            kSecAttrService as String: "app.orumai.native-vault.v1",
            kSecAttrAccount as String: account,
        ]
    }

    func remove() async throws {
        let status = SecItemDelete(query as CFDictionary)
        // Attempt both deletions even if the Keychain is currently locked.
        try removeFile()
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw DeviceAccessError.unavailable
        }
    }

    func removeFile() throws {
        do {
            try FileManager.default.removeItem(at: file)
        } catch CocoaError.fileNoSuchFile {}
    }
}
