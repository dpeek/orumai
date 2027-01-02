import Foundation
import Testing

@testable import OrumaiCore

struct VaultSnapshotTests {
    private typealias Object = [String: Any]

    private func altered(_ edit: (inout Object, inout [Object]) throws -> Void) throws -> Data {
        var json = try #require(JSONSerialization.jsonObject(with: VaultFixture.data) as? Object)
        var items = try #require(json["items"] as? [Object])
        try edit(&json, &items)
        json["items"] = items
        return try JSONSerialization.data(withJSONObject: json)
    }

    @Test func readsWebVaultIndex() throws {
        let snapshot = try VaultSnapshot(data: VaultFixture.data)
        #expect(snapshot.itemCount == 2)
        let entries = try snapshot.unlock(password: VaultFixture.password)
        #expect(entries.map(\.name) == VaultFixture.names)
        #expect(entries.map(\.type) == [1, 5])
        #expect(entries.map(\.archived) == [false, true])
        #expect(entries.map(\.requiresMasterPassword) == [false, true])
        #expect(entries.first?.id == "6d2d4e5c-fe2b-4b02-b33b-952b37ab95d5")
    }

    @Test func emptyVaultStillChecksMasterPasswordAndIgnoresTrash() throws {
        let data = try altered { json, items in
            json["trash"] = items
            items = []
        }
        let snapshot = try VaultSnapshot(data: data)
        #expect(snapshot.itemCount == 0)
        #expect(try snapshot.unlock(password: VaultFixture.password).isEmpty)
        #expect(throws: VaultError.invalidPassword) { try snapshot.unlock(password: "wrong password") }
    }

    @Test func rejectsMismatchedKeyIDAndChangedWrappedKey() throws {
        let mismatch = try altered { json, _ in json["keyId"] = String(repeating: "a", count: 32) }
        let snapshot = try VaultSnapshot(data: mismatch)
        #expect(throws: VaultError.invalidSnapshot) { try snapshot.unlock(password: VaultFixture.password) }

        let swapped = try altered { json, items in json["wrappedKey"] = items[0]["wrappedKey"] }
        let corrupted = try VaultSnapshot(data: swapped)
        #expect(throws: VaultError.invalidPassword) { try corrupted.unlock(password: VaultFixture.password) }
    }

    @Test func rejectsUnsupportedOrMalformedEnvelopeBeforeDerivation() throws {
        for (field, value): (String, Any) in [
            ("kdfIterations", 1), ("kdfIterations", Int.max), ("keyId", "broken"),
            ("kdfSalt", ""), ("kdfSalt", String(repeating: "x", count: 321)), ("wrappedKey", "plaintext"),
        ] {
            let data = try altered { json, _ in json[field] = value }
            #expect(throws: VaultError.invalidSnapshot) { try VaultSnapshot(data: data) }
        }
    }

    @Test func rejectsMalformedIndexEntries() throws {
        for (field, value): (String, Any) in [
            ("type", 9), ("archivedAt", -1), ("id", "not an identifier"),
            ("id", "6D2D4E5C-FE2B-4B02-B33B-952B37AB95D5"), ("requiresMasterPassword", NSNull()),
            ("name", "plaintext"), ("name", "2.invalid|base64|encoding"),
        ] {
            let data = try altered { _, items in items[1][field] = value }
            #expect(throws: VaultError.self) { try VaultSnapshot(data: data) }
        }
    }

    @Test(arguments: ["wrappedKey", "name"], [0, 1, 2])
    func authenticatesEachItemBeforeDisplayingAnyTitle(field: String, part: Int) throws {
        let data = try altered { _, items in
            let value = try #require(items[1][field] as? String)
            var parts = value.dropFirst(2).split(separator: "|").map(String.init)
            var bytes = try #require(Data(base64Encoded: parts[part]))
            bytes[0] ^= 1
            parts[part] = bytes.base64EncodedString()
            items[1][field] = "2." + parts.joined(separator: "|")
        }
        let snapshot = try VaultSnapshot(data: data)
        #expect(throws: VaultError.invalidItem) { try snapshot.unlock(password: VaultFixture.password) }
    }
}
