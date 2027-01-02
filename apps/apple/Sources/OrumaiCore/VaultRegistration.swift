import CryptoKit
import Foundation

extension VaultSnapshot {
    // UP, UV, BE and BS for verified credentials stored in the remote vault.
    // AT on registration. Synced passkeys use the zero-counter convention.
    static func authenticatorData(domain: String, registration: Bool) -> Data {
        var data = Data(SHA256.hash(data: Data(domain.utf8)))
        data.append(registration ? 0x5d : 0x1d)
        data.append(Data(repeating: 0, count: 4))
        return data
    }

    private func checkExclusions(_ excluded: Set<Data>, domain: String, userKey: VaultKey) throws {
        guard !excluded.isEmpty else { return }
        // Check even archived or protected logins. Only open the RP and ID.
        for item in items {
            try Task.checkCancellation()
            guard item.type == 1, let passkeys = item.details?.credentials?.fido2Credentials,
                !passkeys.isEmpty
            else { continue }
            let key = try item.open(using: userKey)
            for passkey in passkeys where try key.text(passkey.rpId) == domain {
                if try excluded.contains(passkey.identifier(key: key)) { throw VaultCredentialError.excluded }
            }
        }
    }

    /// Prepare an encrypted /api/vault/import request after user verification.
    /// Return the attestation to the platform only after verified server persistence.
    public func registration(
        key: Data, domain: String, username: String, userHandle: Data, excluded: [Data]
    ) throws -> (body: Data, credentialID: Data, attestation: Data) {
        guard VaultCredential.validDomain(domain), VaultCredential.validUsername(username),
            (1...64).contains(userHandle.count), excluded.allSatisfy({ (1...1023).contains($0.count) })
        else { throw VaultError.invalidItem }
        let user = try userKey(key)
        try checkExclusions(Set(excluded), domain: domain, userKey: user)

        var bytes = try VaultKey.randomBytes(64)
        defer { bytes.resetBytes(in: bytes.indices) }
        guard let item = VaultKey(bytes) else { throw VaultError.invalidItem }
        let id = try VaultKey.randomBytes(32)
        let privateKey = P256.Signing.PrivateKey()
        var der = privateKey.derRepresentation
        defer { der.resetBytes(in: der.indices) }
        var passkey = try [
            "credentialId": "b64." + id.vaultBase64URL,
            "keyType": "public-key", "keyAlgorithm": "ECDSA", "keyCurve": "P-256",
            "keyValue": der.vaultBase64URL, "rpId": domain, "rpName": domain,
            "counter": "0", "discoverable": "true", "userHandle": userHandle.vaultBase64URL,
            "userName": username, "userDisplayName": username,
        ].mapValues(item.seal)
        passkey["creationDate"] = Date().ISO8601Format()

        let address = "https://" + domain
        let checksum = Data(SHA256.hash(data: Data(address.utf8))).base64EncodedString()
        let website: [String: Any] = [
            "uri": try item.seal(address), "uriChecksum": try item.seal(checksum), "match": 1,
        ]
        let login: [String: Any] = [
            "username": try item.seal(username), "uris": [website], "fido2Credentials": [passkey],
        ]
        let cipher: [String: Any] = [
            "type": 1, "name": try item.seal(domain), "key": try user.wrap(bytes), "login": login,
        ]
        let body = try JSONSerialization.data(
            withJSONObject: [
                "keyId": keyId, "ciphers": [cipher], "folders": [], "folderRelationships": [],
            ] as [String: Any])
        return (body, id, try Self.attestation(domain: domain, id: id, publicKey: privateKey.publicKey))
    }

    /// Verify the newly fetched vault can recover the exact signing key before
    /// completing a registration that declares a synced backup.
    public func confirmRegistration(key: Data, credential: VaultCredential, attestation: Data) throws {
        guard let id = credential.credentialID else { throw VaultError.invalidItem }
        let recovered = try signingKey(key: key, credential: credential)
        guard
            try Self.attestation(domain: credential.domain, id: id, publicKey: recovered.publicKey)
                == attestation
        else { throw VaultError.invalidItem }
    }

    private static func attestation(domain: String, id: Data, publicKey: P256.Signing.PublicKey) throws
        -> Data
    {
        let point = publicKey.x963Representation
        guard point.count == 65, point.first == 0x04, id.count == 32 else { throw VaultError.invalidItem }
        var data = authenticatorData(domain: domain, registration: true)
        data.append(Data(repeating: 0, count: 16))  // Anonymous AAGUID
        data.append(contentsOf: [0, 32])
        data.append(id)

        // COSE EC2 {1: 2, 3: -7, -1: 1, -2: x, -3: y}.
        data.append(contentsOf: [0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 32])
        data.append(point.dropFirst().prefix(32))
        data.append(contentsOf: [0x22, 0x58, 32])
        data.append(point.suffix(32))

        // CBOR {"fmt": "none", "attStmt": {}, "authData": <164 bytes>}.
        var object = Data([0xa3, 0x63])
        object.append(contentsOf: "fmt".utf8)
        object.append(0x64)
        object.append(contentsOf: "none".utf8)
        object.append(0x67)
        object.append(contentsOf: "attStmt".utf8)
        object.append(contentsOf: [0xa0, 0x68])
        object.append(contentsOf: "authData".utf8)
        object.append(contentsOf: [0x58, UInt8(data.count)])
        object.append(data)
        return object
    }
}
