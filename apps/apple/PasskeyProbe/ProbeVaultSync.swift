#if PROBE_VAULT_SYNC
import CryptoKit
import Foundation
import LocalAuthentication
import Security

// The signed host relays ciphertext between its sandboxed extension and the
// local test runner over stdin/stdout. No server connection from the provider.
enum ProbeVaultSync {
    typealias Store = RoundtripVault
    typealias Snapshot = ProbeVaultCodec.Snapshot
    private struct Setup: Codable {
        let password: String
        let snapshot: Snapshot
    }
    static let slots: [Store.Slot] = [.setup, .pending, .restored]

    private static func putEncrypted(_ bytes: Data, _ slot: Store.Slot) throws {
        guard slot == .pending || slot == .restored else { throw Store.Failure.invalid }
        var query = try Store.item(slot)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        query[kSecValueData as String] = bytes
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw Store.Failure.keychain(status) }
    }

    // One empty vault, one upload, one read-back after a fresh server login.
    static func relay() throws {
        guard try !Store.Slot.allCases.contains(where: Store.contains),
            let line = readLine()
        else { throw Store.Failure.existing }
        let setup = try JSONDecoder().decode(Setup.self, from: Data(line.utf8))
        guard setup.snapshot.items.isEmpty, setup.snapshot.kdfSalt == "owner@oneapp.test",
            setup.password.utf8.count == 43
        else { throw Store.Failure.invalid }
        try Store.protect(JSONEncoder().encode(setup), slot: .setup)
        FileHandle.standardOutput.write(Data("ready\n".utf8))
        for _ in 0..<3000 {
            if let data = try Store.read(.pending) {
                let item = try JSONDecoder().decode(ProbeVaultCodec.Item.self, from: data)
                guard item.keyId == setup.snapshot.keyId else { throw Store.Failure.invalid }
                FileHandle.standardOutput.write(data + Data([10]))
                guard let response = readLine() else { throw Store.Failure.unavailable }
                let snapshot = try JSONDecoder().decode(Snapshot.self, from: Data(response.utf8))
                guard try Store.contains(.setup), try Store.contains(.pending),
                    snapshot.keyId == setup.snapshot.keyId, snapshot.items.count == 1,
                    snapshot.items[0].wrappedKey == item.wrappedKey
                else { throw Store.Failure.invalid }
                try putEncrypted(JSONEncoder().encode(snapshot), .restored)
                try Store.delete(.pending)
                return
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        throw Store.Failure.unavailable
    }

    private static func configuration(_ context: LAContext) throws -> Setup {
        guard let bytes = try Store.read(.setup, context: context) else { throw Store.Failure.unavailable }
        return try JSONDecoder().decode(Setup.self, from: bytes)
    }

    @MainActor static func save(key: P256.Signing.PrivateKey, id: Data, context: LAContext) async throws {
        let setup = try configuration(context)
        let item = try ProbeVaultCodec.seal(
            id: id, privateKey: key, password: setup.password, snapshot: setup.snapshot)
        try putEncrypted(JSONEncoder().encode(item), .pending)
        // Do not publish an identity or return a registration to macOS until
        // the restarted Worker has returned the same recoverable credential.
        for _ in 0..<300 {
            try await Task.sleep(for: .milliseconds(100))
            if let data = try Store.read(.restored) {
                let snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
                let result = try ProbeVaultCodec.recover(password: setup.password, snapshot: snapshot)
                guard result.id == id, snapshot.keyId == setup.snapshot.keyId,
                    result.privateKey.publicKey.x963Representation == key.publicKey.x963Representation
                else { throw Store.Failure.invalid }
                return
            }
        }
        throw Store.Failure.unavailable
    }

    static func recover(context: LAContext) throws -> (Data, P256.Signing.PrivateKey) {
        let setup = try configuration(context)
        guard let data = try Store.read(.restored) else { throw Store.Failure.unavailable }
        let snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
        guard snapshot.keyId == setup.snapshot.keyId else { throw Store.Failure.invalid }
        return try ProbeVaultCodec.recover(password: setup.password, snapshot: snapshot)
    }
}
#endif
