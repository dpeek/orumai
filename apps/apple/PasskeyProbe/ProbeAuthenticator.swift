import CryptoKit
import Foundation
import Security

// Single-RP test authenticator. The provider verifies the user before each
// operation and selects the private key by the full credential ID.
enum ProbeAuthenticator {
    static let domain = "passkeys.orumai.test"
    static let username = "probe@orumai.test"
    static let userHandle = Data("orumai-probe-roundtrip-v1".utf8)
    private static let prefix = Data("ORUPRB01".utf8)
    private static let idLength = 32

    enum Failure: Error {
        case randomSource, credentialID, publicKey, clientDataHash
    }

    static func newCredentialID() throws -> Data {
        var random = [UInt8](repeating: 0, count: idLength - prefix.count)
        guard SecRandomCopyBytes(kSecRandomDefault, random.count, &random) == errSecSuccess else {
            throw Failure.randomSource
        }
        return prefix + Data(random)
    }

    static func isValidID(_ id: Data) -> Bool {
        id.count == idLength && id.starts(with: prefix)
    }

    private static func authenticatorData(registration: Bool) -> Data {
        var data = Data(SHA256.hash(data: Data(domain.utf8)))
        // User present and verified. Attested credential data only on creation.
        // BE + BS are fixed for this isolated .test fixture. Only the recovery
        // build checks an encrypted backup before completing registration.
        data.append(registration ? 0x5d : 0x1d)
        data.append(Data(repeating: 0, count: 4))
        return data
    }

    static func attestation(credentialID: Data, publicKey: P256.Signing.PublicKey) throws -> Data {
        guard isValidID(credentialID) else { throw Failure.credentialID }
        let point = publicKey.x963Representation
        guard point.count == 65, point.first == 0x04 else { throw Failure.publicKey }
        var data = authenticatorData(registration: true)
        data.append(Data(repeating: 0, count: 16))  // Anonymous AAGUID
        data.append(contentsOf: [0, UInt8(idLength)])
        data.append(credentialID)

        // Canonical CBOR COSE_Key {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}.
        data.append(contentsOf: [0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01])
        data.append(contentsOf: [0x21, 0x58, 32])
        data.append(point.dropFirst().prefix(32))
        data.append(contentsOf: [0x22, 0x58, 32])
        data.append(point.suffix(32))

        // Fixed "none" attestation. The 164 bytes above fit a one-byte CBOR length.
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

    static func assertion(
        credentialID: Data, clientDataHash: Data, privateKey: P256.Signing.PrivateKey
    ) throws -> (authenticatorData: Data, signature: Data) {
        guard isValidID(credentialID) else { throw Failure.credentialID }
        guard clientDataHash.count == SHA256.byteCount else { throw Failure.clientDataHash }
        let data = authenticatorData(registration: false)
        let signature = try privateKey.signature(for: data + clientDataHash)
        return (data, signature.derRepresentation)
    }
}
