import CryptoKit
import Foundation
import Testing

@testable import OrumaiCore

struct VaultCredentialTests {
    private typealias Object = [String: Any]
    private let domain = "login.example.test"
    private let username = "café@orumai.test"
    private let handle = Data([0, 254, 255])
    private let hash = Data(repeating: 42, count: 32)
    private let vault: VaultSnapshot
    private let key: Data

    init() throws {
        vault = try VaultSnapshot(data: VaultFixture.data)
        key = try vault.unlockKey(password: VaultFixture.password)
    }

    private func snapshot(_ item: Object) throws -> VaultSnapshot {
        var envelope = try #require(JSONSerialization.jsonObject(with: VaultFixture.data) as? Object)
        envelope["items"] = [item]
        return try VaultSnapshot(data: JSONSerialization.data(withJSONObject: envelope))
    }

    /// Simulate how the Worker maps an imported cipher into a new vault item.
    private func importItem(_ body: Data, edit: (inout Object) throws -> Void = { _ in }) throws -> Object {
        let request = try #require(JSONSerialization.jsonObject(with: body) as? Object)
        #expect(request["keyId"] as? String == vault.keyId)
        let ciphers = try #require(request["ciphers"] as? [Object])
        try #require(ciphers.count == 1)
        let cipher = ciphers[0]
        var login = try #require(cipher["login"] as? Object)
        try edit(&login)
        return [
            "id": "1d1d4420-d00d-417f-bc39-31ed6534b6d6",
            "type": try #require(cipher["type"] as? Int),
            "name": try #require(cipher["name"] as? String),
            "wrappedKey": try #require(cipher["key"] as? String),
            "requiresMasterPassword": false, "archivedAt": NSNull(), "details": ["credentials": login],
        ]
    }

    @Test func deviceKeyUnlocksAndRewrapInvalidatesVersion() throws {
        #expect(key.count == 32)
        #expect(try vault.unlock(key: key).map(\.name) == VaultFixture.names)
        #expect(throws: VaultError.invalidPassword) { try vault.unlockKey(password: "wrong") }
        for n in [0, 31, 32, 33] {
            let wrong = Data(repeating: 0, count: n)
            #expect(throws: VaultError.invalidPassword) { try vault.credentials(key: wrong) }
        }

        var json = try #require(JSONSerialization.jsonObject(with: VaultFixture.data) as? Object)
        let items = try #require(json["items"] as? [Object])
        let reduced = try snapshot(items[0])
        #expect(reduced.unlockVersion == vault.unlockVersion)
        json["wrappedKey"] = items[0]["wrappedKey"]
        let rewrapped = try VaultSnapshot(data: JSONSerialization.data(withJSONObject: json))
        #expect(rewrapped.keyId == vault.keyId)
        #expect(rewrapped.unlockVersion != vault.unlockVersion)
    }

    @Test func passwordsRequireExactHTTPSWithAnAuthenticatedChecksum() throws {
        let itemKey = try vault.items[0].open(using: vault.userKey(key))
        func website(_ url: String, match: Int? = nil) throws -> Object {
            let checksum = Data(SHA256.hash(data: Data(url.utf8))).base64EncodedString()
            var entry: Object = ["uri": try itemKey.seal(url), "uriChecksum": try itemKey.seal(checksum)]
            entry["match"] = match
            return entry
        }
        var urls = try [
            website("https://LOGIN.example.test:443/path", match: 1),
            website("https://login.example.test", match: 0),
            website("https://other.example.test/?continue=true"),
            website("http://insecure.test"), website("https://localhost"), website("https://127.0.0.1"),
            website("https://user@untrusted.test"), website("https://bad.test:8443"),
            website("https://escaped%2etest"), website("https://path.test\\other"),
        ]
        for mode in [2, 3, 4, 5] {
            urls.append(try website("https://restricted.test", match: mode))
        }
        urls.append(["uri": try itemKey.seal("https://missing.test")])
        urls.append(["uri": try itemKey.seal("https://bad.test"), "uriChecksum": try itemKey.seal("wrong")])

        var login: Object = [
            "username": try itemKey.seal(username), "password": try itemKey.seal("🍏ᄀ-秘密"), "uris": urls,
            "totp": try itemKey.seal("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"),
        ]
        let json = try #require(JSONSerialization.jsonObject(with: VaultFixture.data) as? Object)
        let items = try #require(json["items"] as? [Object])
        var item = items[0]
        item["details"] = ["credentials": login]
        let current = try snapshot(item)
        let identities = try current.credentials(key: key)
        for kind in [VaultCredential.Kind.password, .oneTimeCode] {
            #expect(identities.filter { $0.kind == kind }.map(\.domain) == [domain, "other.example.test"])
        }
        #expect(Set(identities.map(\.recordID)).count == 4)
        let identity = try #require(identities.first { $0.kind == .password })
        let code = try #require(identities.first { $0.kind == .oneTimeCode })
        let generator = try current.totp(key: key, credential: code)
        #expect(try generator.code(at: Date(timeIntervalSince1970: 59)) == "287082")
        #expect(throws: VaultError.invalidItem) { try current.password(key: key, credential: code) }
        #expect(throws: VaultError.invalidItem) { try current.totp(key: key, credential: identity) }
        let wrongKind = VaultCredential(
            recordID: code.recordID, domain: code.domain, username: code.username, kind: .password)
        #expect(throws: VaultError.invalidItem) { try current.password(key: key, credential: wrongKind) }
        #expect(try current.password(key: key, credential: identity) == "🍏ᄀ-秘密")
        #expect(throws: VaultError.invalidItem) {
            try current.assertion(key: key, credential: identity, clientDataHash: hash)
        }
        let forged = VaultCredential(
            recordID: identity.recordID, domain: "other.example.test", username: username,
            kind: .password)
        #expect(throws: VaultError.invalidItem) { try current.password(key: key, credential: forged) }

        for (field, value): (String, Any) in [
            ("archivedAt", 100), ("requiresMasterPassword", true),
            ("details", ["credentials": login, "reprompt": 1] as Object),
        ] {
            var changed = item
            changed[field] = value
            let locked = try snapshot(changed)
            #expect(try locked.credentials(key: key).isEmpty)
            #expect(throws: VaultError.invalidItem) { try locked.password(key: key, credential: identity) }
            #expect(throws: VaultError.invalidItem) { try locked.totp(key: key, credential: code) }
        }

        login["totp"] = try itemKey.seal("unsupported!")
        item["details"] = ["credentials": login]
        let invalid = try snapshot(item)
        #expect(try invalid.credentials(key: key) == identities.filter { $0.kind == .password })
        #expect(throws: VaultError.invalidItem) { try invalid.totp(key: key, credential: code) }

        login["totp"] = try itemKey.seal("JBSWY3DPEHPK3PXP")
        login["password"] = nil
        login["username"] = nil
        item["details"] = ["credentials": login]
        let standalone = try snapshot(item).credentials(key: key)
        #expect(standalone.count == 2)
        #expect(standalone.allSatisfy { $0.kind == .oneTimeCode && $0.username == $0.domain })
    }

    @Test func passkeyImportAndVerifiedAssertion() throws {
        let request = try vault.registration(
            key: key, domain: domain, username: username, userHandle: handle, excluded: [])
        let wire = String(decoding: request.body, as: UTF8.self)
        #expect(!wire.contains(username))
        #expect(!wire.contains(domain))
        let item = try importItem(request.body) { login in
            let passkeys = try #require(login["fido2Credentials"] as? [[String: String]])
            try #require(passkeys.count == 1)
            for (field, value) in passkeys[0] where field != "creationDate" {
                #expect(value.hasPrefix("2."))
            }
        }
        let synced = try snapshot(item)
        #expect(try synced.unlock(key: key).first?.name == domain)
        let identities = try synced.credentials(key: key)
        try #require(identities.count == 1)
        let identity = identities[0]
        #expect(identity.domain == domain)
        #expect(identity.username == username)
        #expect(identity.userHandle == handle)
        #expect(identity.credentialID == request.credentialID)
        try synced.confirmRegistration(key: key, credential: identity, attestation: request.attestation)
        var altered = request.attestation
        try #require(altered.count == 194)
        altered[193] ^= 1
        #expect(throws: VaultError.invalidItem) {
            try synced.confirmRegistration(key: key, credential: identity, attestation: altered)
        }

        let auth = Data(request.attestation.suffix(164))
        let rpHash = Data(SHA256.hash(data: Data(domain.utf8)))
        #expect(auth.prefix(32) == rpHash)
        #expect(auth[32] == 0x5d)
        #expect(auth[33..<53] == Data(repeating: 0, count: 20))
        #expect(auth[53..<55] == Data([0, 32]))
        #expect(auth[55..<87] == request.credentialID)
        #expect(auth[87..<97] == Data([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32]))
        #expect(auth[129..<132] == Data([0x22, 0x58, 32]))
        let point = Data([4]) + auth[97..<129] + auth[132..<164]
        let publicKey = try P256.Signing.PublicKey(x963Representation: point)
        let result = try synced.assertion(key: key, credential: identity, clientDataHash: hash)
        #expect(result.authenticatorData == rpHash + Data([0x1d, 0, 0, 0, 0]))
        let signature = try P256.Signing.ECDSASignature(derRepresentation: result.signature)
        #expect(publicKey.isValidSignature(signature, for: result.authenticatorData + hash))
        #expect(!publicKey.isValidSignature(signature, for: result.authenticatorData + rpHash))
    }

    @Test func checksExclusionsEvenWhenProtectedAndRebindsBeforeUse() throws {
        let request = try vault.registration(
            key: key, domain: domain, username: username, userHandle: handle, excluded: [])
        let item = try importItem(request.body)
        let synced = try snapshot(item)
        let identity = try #require(synced.credentials(key: key).first)
        let id = request.credentialID
        let record = identity.recordID
        for (recordID, rp, name, identifier, user) in [
            ("other", domain, username, id, handle), (record, "other.test", username, id, handle),
            (record, domain, username.decomposedStringWithCanonicalMapping, id, handle),
            (record, domain, username, hash, handle), (record, domain, username, id, hash),
        ] {
            let forged = VaultCredential(
                recordID: recordID, domain: rp, username: name,
                kind: .passkey(id: identifier, userHandle: user))
            #expect(throws: VaultError.invalidItem) {
                try synced.assertion(key: key, credential: forged, clientDataHash: hash)
            }
        }
        #expect(throws: VaultError.invalidItem) { try synced.password(key: key, credential: identity) }
        #expect(throws: VaultError.invalidItem) {
            try synced.assertion(key: key, credential: identity, clientDataHash: Data())
        }
        for (field, value): (String, Any) in [("archivedAt", 0), ("requiresMasterPassword", true)] {
            var changed = item
            changed[field] = value
            let locked = try snapshot(changed)
            #expect(try locked.credentials(key: key).isEmpty)
            #expect(throws: VaultError.invalidItem) {
                try locked.assertion(key: key, credential: identity, clientDataHash: hash)
            }
            #expect(throws: VaultCredentialError.excluded) {
                try locked.registration(
                    key: key, domain: domain, username: "other", userHandle: hash, excluded: [id])
            }
        }
        _ = try synced.registration(
            key: key, domain: "other.test", username: username, userHandle: handle, excluded: [id])
    }

    @Test func importedPasskeysFailClosed() throws {
        let request = try vault.registration(
            key: key, domain: domain, username: username, userHandle: handle, excluded: [])
        let synced = try snapshot(importItem(request.body))
        let itemKey = try synced.items[0].open(using: synced.userKey(key))
        func edited(_ edit: (inout [[String: String]]) throws -> Void) throws -> VaultSnapshot {
            let item = try importItem(request.body) { login in
                var passkeys = try #require(login["fido2Credentials"] as? [[String: String]])
                try edit(&passkeys)
                login["fido2Credentials"] = passkeys
            }
            return try snapshot(item)
        }
        for (field, value) in [
            ("keyType", "unsupported"), ("keyCurve", "P-384"), ("keyAlgorithm", "RSA"),
            ("counter", "1"), ("discoverable", "false"),
        ] {
            let unsupported = try edited { $0[0][field] = try itemKey.seal(value) }
            #expect(try unsupported.credentials(key: key).isEmpty)
        }
        let duplicate = try edited { $0.append($0[0]) }
        #expect(throws: VaultError.invalidItem) { try duplicate.credentials(key: key) }
        let malformed = try edited { $0[0]["credentialId"] = try itemKey.seal("b64.$") }
        #expect(throws: VaultError.invalidItem) { try malformed.credentials(key: key) }
        let stale = try #require(synced.credentials(key: key).first)
        let tampered = try edited {
            let value = try #require($0[0]["keyValue"])
            let parts = value.split(separator: "|")
            var mac = try #require(Data(base64Encoded: String(parts[2])))
            mac[0] ^= 1
            $0[0]["keyValue"] = parts.prefix(2).joined(separator: "|") + "|" + mac.base64EncodedString()
        }
        #expect(try tampered.credentials(key: key).isEmpty)
        #expect(throws: VaultError.invalidItem) {
            try tampered.assertion(key: key, credential: stale, clientDataHash: hash)
        }
        let invalid = try edited { $0[0]["keyValue"] = try itemKey.seal("badKey") }
        #expect(throws: VaultError.invalidItem) {
            try invalid.assertion(key: key, credential: stale, clientDataHash: hash)
        }
        let legacy = try edited {
            $0[0]["credentialId"] = try itemKey.seal("00010203-0405-0607-0809-0a0b0c0d0e0f")
        }
        #expect(try legacy.credentials(key: key).first?.credentialID == Data(0...15))
    }

    @Test func rejectsAmbiguousRegistrationInputs() throws {
        let longHandle = Data(repeating: 0, count: 65)
        for (rp, name, user, excluded): (String, String, Data, [Data]) in [
            ("example.test.", username, handle, []), ("UPPER.test", username, handle, []),
            ("localhost", username, handle, []), ("127.0.0.1", username, handle, []),
            ("https://example.test", username, handle, []), ("a.-bad.test", username, handle, []),
            ("one..test", username, handle, []), (domain, "\u{202e}user", handle, []),
            (domain, "   ", handle, []), (domain, username, Data(), []), (domain, username, longHandle, []),
            (domain, username, handle, [Data()]), (domain, username, handle, [Data(count: 1024)]),
        ] {
            #expect(throws: VaultError.invalidItem) {
                try vault.registration(
                    key: key, domain: rp, username: name, userHandle: user, excluded: excluded)
            }
        }
    }
}

struct TOTPTests {
    private let seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    private let uri = "otpauth://totp/Example:alice?secret="

    @Test func matchesRFC6238IncludingLeadingZeros() throws {
        // The keys in RFC 6238 Appendix A are 20, 32 and 64 bytes respectively.
        let sha1 = try #require(TOTP(uri + seed + "&digits=8&algorithm=SHA1"))
        let sha256 = try #require(TOTP(uri + seed + "GEZDGNBVGY3TQOJQGEZA&digits=8&algorithm=SHA256"))
        let sha512 = try #require(
            TOTP(uri + String(repeating: seed, count: 3) + "GEZDGNA&digits=8&algorithm=SHA512"))
        for (seconds, a, b, c): (TimeInterval, String, String, String) in [
            (59, "94287082", "46119246", "90693936"),
            (1_111_111_109, "07081804", "68084774", "25091201"),
            (1_111_111_111, "14050471", "67062674", "99943326"),
            (1_234_567_890, "89005924", "91819424", "93441116"),
            (2_000_000_000, "69279037", "90698825", "38618901"),
            (20_000_000_000, "65353130", "77737706", "47863826"),
        ] {
            let date = Date(timeIntervalSince1970: seconds)
            #expect(try sha1.code(at: date) == a)
            #expect(try sha256.code(at: date) == b)
            #expect(try sha512.code(at: date) == c)
        }
    }

    @Test func rawSeedUsesThirtySecondStepsAndFullWidthCounter() throws {
        let totp = try #require(TOTP(" gezd-gnbv\tgy3t qoJQ\nGEZDGNBVGY3TQOJQ "))
        #expect(totp.period == 30)
        #expect(try totp.code(at: Date(timeIntervalSince1970: 0)) == "755224")
        #expect(try totp.code(at: Date(timeIntervalSince1970: 29.999)) == "755224")
        #expect(try totp.code(at: Date(timeIntervalSince1970: 30)) == "287082")
        #expect(try totp.code(at: Date(timeIntervalSince1970: 4_294_967_296 * 30)) == "999456")
        for seconds: TimeInterval in [-1, .nan, .infinity, .greatestFiniteMagnitude] {
            #expect(throws: VaultError.invalidItem) {
                try totp.code(at: Date(timeIntervalSince1970: seconds))
            }
        }
    }

    @Test func honorsURIParametersAndCustomRollover() throws {
        let input = " OTPAUTH://TOTP/Example%20Co:alice?%53ECRET=\(seed)"
        let totp = try #require(TOTP(input + "&issuer=Example%20Co&Algorithm=sha1&DIGITS=7&period=045 "))
        #expect(totp.period == 45)
        #expect(try totp.code(at: Date(timeIntervalSince1970: 44.999)) == "4755224")
        #expect(try totp.code(at: Date(timeIntervalSince1970: 45)) == "4287082")
        #expect(TOTP(uri + seed + "&period=1")?.period == 1)
        #expect(TOTP(uri + seed + "&period=86400")?.period == 86400)
    }

    @Test func acceptsValidRFC4648PaddingOrNoPadding() throws {
        let date = Date(timeIntervalSince1970: 0)
        for (encoded, expected) in [
            ("MY======", "531249"), ("MZXQ====", "429512"), ("MZXW6===", "937425"),
            ("MZXW6YQ=", "819306"), ("MZXW6YTB", "564898"),
        ] {
            let raw = try #require(TOTP(encoded.replacingOccurrences(of: "=", with: "")))
            let padded = try #require(TOTP(uri + encoded.replacingOccurrences(of: "=", with: "%3D")))
            #expect(try raw.code(at: date) == expected)
            #expect(try padded.code(at: date) == expected)
        }
    }

    @Test func rejectsInvalidBase32AndUnsupportedProvisioningFormats() {
        for input in [
            "", " - ", "0", "A", "AAA", "AAAAAA", "MZ", "MZ======", "MY=", "MY=======", "M=Y",
            "MY\u{a0}", "ＭＹ", "ſY", "MY+", "steam://MY", "https://totp/example?secret=MY",
            "otpauth://hotp/example?secret=MY", "otpauth://user@totp/example?secret=MY",
            "otpauth://totp:80/example?secret=MY", "otpauth://totp/?secret=MY",
            "otpauth://totp/%xx?secret=MY", "otpauth://totp/example?issuer=ACME", uri,
        ] {
            #expect(TOTP(input) == nil)
        }
        for suffix in [
            "#", "+", "&secret=MY", "&%53ecret=MY", "&issuer=a&ISSUER=b", "&counter=0", "&issuer=%FF",
            "&issuer", "&=1", "&issuer=Example Co", "&algorithm=MD5", "&digits=9", "&digits=06",
            "&period=0", "&period=86401", "&period=1.5", "&period=1e2", "&period=+5",
        ] {
            #expect(TOTP(uri + "MY" + suffix) == nil)
        }
    }
}
