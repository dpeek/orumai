import Foundation
import Security
import Testing

@testable import OrumaiCore

struct LegacyVaultCacheTests {
    @Test func removesOnlyTheOldSnapshotWithoutReadingIt() throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let cache = LegacyVaultCache(directory: root)
        let file = root.appending(path: "session-v1.bin")
        let unrelated = root.appending(path: "unrelated")
        try Data([1]).write(to: file)
        try Data([2]).write(to: unrelated)
        try cache.removeFile()
        try cache.removeFile()
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(try Data(contentsOf: unrelated) == Data([2]))
    }

    #if targetEnvironment(simulator)
    @Test func upgradeDeletesOldDeviceKeyAndFile() async throws {
        try #require(ProcessInfo.processInfo.environment["ORUMAI_UNIT_TEST_HOST"] == "1")
        let id = UUID().uuidString
        let root = URL.temporaryDirectory.appending(path: id)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        let cache = LegacyVaultCache(directory: root, account: "test-" + id)
        var item = cache.query
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        item[kSecValueData as String] = Data(repeating: 1, count: 32)
        defer {
            SecItemDelete(cache.query as CFDictionary)
            try? FileManager.default.removeItem(at: root)
        }
        try #require(SecItemAdd(item as CFDictionary, nil) == errSecSuccess)
        let file = root.appending(path: "session-v1.bin")
        try Data([1]).write(to: file)
        try await cache.remove()
        try await cache.remove()
        #expect(SecItemCopyMatching(cache.query as CFDictionary, nil) == errSecItemNotFound)
        #expect(!FileManager.default.fileExists(atPath: file.path))
    }
    #endif
}
