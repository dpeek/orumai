import CryptoKit
import Foundation

extension Data {
    fileprivate var base64url: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

// Standalone synthetic client. The recovery build runs exactly one operation
// per process so a sign-in cannot reuse the registration key from memory.
@main
struct Roundtrip {
    private let key: P256.Signing.PrivateKey
    private let id: Data

    private struct Request: Decodable {
        enum Mode: String, Decodable { case register, discover, known }
        let mode: Mode
        let challenge: String
        let origin: String
        let allowedID: String?
    }

    private enum Failure: Error { case invalidOrigin, unexpectedSuccess }

    static func main() throws {
        #if PROBE_RECOVERY
        do {
            guard let line = readLine() else { throw Failure.invalidOrigin }
            let input = try JSONDecoder().decode(RecoveryInput.self, from: Data(line.utf8))
            let output = try recoverOrCreate(input)
            FileHandle.standardOutput.write(output + Data([0x0a]))
        } catch {
            // Never include the request, decrypted material or decoder diagnostics.
            print(#"{"rejected":true}"#)
        }
        #else
        let fixture = Roundtrip(key: P256.Signing.PrivateKey(), id: try ProbeAuthenticator.newCredentialID())
        if CommandLine.arguments.dropFirst() == ["--respond"] {
            while let line = readLine() {
                let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
                let response = try fixture.respond(request)
                FileHandle.standardOutput.write(response + Data([0x0a]))
            }
        } else {
            try fixture.check()
        }
        #endif
    }

    #if PROBE_RECOVERY
    private struct RecoveryInput: Decodable {
        let request: Request
        let snapshot: ProbeVaultCodec.Snapshot
        let password: String
    }

    private static func recoverOrCreate(_ input: RecoveryInput) throws -> Data {
        let client: Self
        var output: [String: Any] = [:]
        if input.request.mode == .register {
            client = Self(key: P256.Signing.PrivateKey(), id: try ProbeAuthenticator.newCredentialID())
            let item = try ProbeVaultCodec.seal(
                id: client.id, privateKey: client.key, password: input.password, snapshot: input.snapshot)
            output["item"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(item))
        } else {
            let saved = try ProbeVaultCodec.recover(password: input.password, snapshot: input.snapshot)
            client = Self(key: saved.privateKey, id: saved.id)
            if input.request.mode == .known, input.request.allowedID != client.id.base64url {
                throw ProbeAuthenticator.Failure.credentialID
            }
        }
        output["credential"] = try JSONSerialization.jsonObject(with: client.respond(input.request))
        return try JSONSerialization.data(withJSONObject: output)
    }
    #endif

    private func respond(_ request: Request) throws -> Data {
        guard let origin = URLComponents(string: request.origin), origin.scheme == "https",
            origin.host == ProbeAuthenticator.domain
        else { throw Failure.invalidOrigin }
        let register = request.mode == .register
        let clientData = try JSONSerialization.data(
            withJSONObject: [
                "type": register ? "webauthn.create" : "webauthn.get",
                "challenge": request.challenge, "origin": request.origin, "crossOrigin": false,
            ], options: [.withoutEscapingSlashes])
        var response: [String: Any] = ["clientDataJSON": clientData.base64url]
        if register {
            let object = try ProbeAuthenticator.attestation(credentialID: id, publicKey: key.publicKey)
            response["attestationObject"] = object.base64url
            response["publicKeyAlgorithm"] = -7
            response["publicKey"] = key.publicKey.derRepresentation.base64url
            response["transports"] = ["internal"]
        } else {
            let assertion = try ProbeAuthenticator.assertion(
                credentialID: id, clientDataHash: Data(SHA256.hash(data: clientData)), privateKey: key)
            response["authenticatorData"] = assertion.authenticatorData.base64url
            response["signature"] = assertion.signature.base64url
            response["userHandle"] = ProbeAuthenticator.userHandle.base64url
        }
        return try JSONSerialization.data(withJSONObject: [
            "id": id.base64url, "rawId": id.base64url, "type": "public-key",
            "authenticatorAttachment": "platform", "clientExtensionResults": [:], "response": response,
        ])
    }

    private func check() throws {
        let otherID = try ProbeAuthenticator.newCredentialID()
        precondition(id != otherID && id.count == 32 && id.starts(with: "ORUPRB01".utf8))
        precondition(ProbeAuthenticator.isValidID(id))
        let object = try ProbeAuthenticator.attestation(credentialID: id, publicKey: key.publicKey)
        let rpHash = Data(SHA256.hash(data: Data("passkeys.orumai.test".utf8)))
        precondition(object.count == 194 && object[28...29] == Data([0x58, 164]))
        let data = Data(object.suffix(164))
        precondition(data.prefix(32) == rpHash && data[32] == 0x5d)
        precondition(data[33..<53] == Data(repeating: 0, count: 20))
        precondition(data[53..<55] == Data([0, 32]) && data[55..<87] == id)
        precondition(data[87..<97] == Data([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32]))
        precondition(data[129..<132] == Data([0x22, 0x58, 32]))
        let point = Data([0x04]) + data[97..<129] + data[132..<164]
        let publicKey = try P256.Signing.PublicKey(x963Representation: point)
        precondition(publicKey.x963Representation == key.publicKey.x963Representation)
        print("PASS credential ID, attestation, flags and COSE public key")

        let hash = Data(SHA256.hash(data: Data("synthetic client data".utf8)))
        let result = try ProbeAuthenticator.assertion(credentialID: id, clientDataHash: hash, privateKey: key)
        precondition(result.authenticatorData == rpHash + Data([0x1d, 0, 0, 0, 0]))
        let signature = try P256.Signing.ECDSASignature(derRepresentation: result.signature)
        precondition(publicKey.isValidSignature(signature, for: result.authenticatorData + hash))
        precondition(!publicKey.isValidSignature(signature, for: result.authenticatorData + otherID))
        print("PASS ES256 assertion and rejection of changed client data")

        for bad in [id.dropLast(), id + Data([0]), Data(repeating: 0, count: 32)] {
            precondition(!ProbeAuthenticator.isValidID(bad))
            do {
                _ = try ProbeAuthenticator.attestation(credentialID: bad, publicKey: key.publicKey)
                throw Failure.unexpectedSuccess
            } catch ProbeAuthenticator.Failure.credentialID {}
            do {
                _ = try ProbeAuthenticator.assertion(credentialID: bad, clientDataHash: hash, privateKey: key)
                throw Failure.unexpectedSuccess
            } catch ProbeAuthenticator.Failure.credentialID {}
        }
        for bad in [hash.dropLast(), hash + Data([0])] {
            do {
                _ = try ProbeAuthenticator.assertion(credentialID: id, clientDataHash: bad, privateKey: key)
                throw Failure.unexpectedSuccess
            } catch ProbeAuthenticator.Failure.clientDataHash {}
        }
        print("PASS invalid IDs and client-data hash sizes rejected")
    }
}
