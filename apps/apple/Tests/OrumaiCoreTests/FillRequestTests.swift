import AuthenticationServices
import Foundation
import Testing

@testable import OrumaiCore

struct FillRequestTests {
    private let site = "login.example.test"
    private let hash = Data(repeating: 1, count: 32)
    private let id = Data([2])
    private let handle = Data([3])

    private func value(
        _ record: String = "record", domain: String = "login.example.test", username: String = "alice",
        id: Data? = nil, handle: Data? = nil
    ) -> VaultCredential {
        let kind: VaultCredential.Kind
        if let id, let handle {
            kind = .passkey(id: id, userHandle: handle)
        } else {
            kind = .password
        }
        return VaultCredential(recordID: record, domain: domain, username: username, kind: kind)
    }

    @Test func usesOnlyMostSpecificServiceAndOnlyPasswords() throws {
        let parent = ASCredentialServiceIdentifier(identifier: "example.test", type: .domain)
        let url = ASCredentialServiceIdentifier(identifier: "https://LOGIN.example.test:443/path", type: .URL)
        let request = try #require(FillRequest.passwords(for: [url, parent]))
        #expect(request.domain == site)
        #expect(request.passwordHost == site)
        #expect(request.canAutoVerify)
        let password = value()
        let second = value("second", username: "bob")
        let others = [
            value("parent", domain: "example.test"), value("subdomain", domain: "a." + site),
            value("sibling", domain: "auth.example.test"), value("passkey", id: id, handle: handle),
        ]
        #expect(request.selection(from: others) == .none)
        #expect(request.selection(from: [password] + others) == .single(password))
        #expect(request.selection(from: [password, second]) == .multiple([password, second]))
        #expect(request.selection(from: [password, password]) == .none)
        #expect(request.selection(from: [value(""), value("invalid", username: " ")]) == .none)
        #expect(FillRequest.passwords(for: []) == nil)
        for address in [
            "http://login.example.test", "https://user@login.example.test", "https://login.example.test:8000",
            "https://%6cogin.example.test", "https://login.example.test:",
            "https://login.example.test\\@evil.test",
        ] {
            let unsafe = ASCredentialServiceIdentifier(identifier: address, type: .URL)
            #expect(FillRequest.passwords(for: [unsafe, parent]) == nil)
        }
    }

    @Test func codesUseOnlyTheExactServiceAndStayOutOfMixedPickers() throws {
        let parent = ASCredentialServiceIdentifier(identifier: "example.test", type: .domain)
        let url = ASCredentialServiceIdentifier(identifier: "https://LOGIN.example.test:443/path", type: .URL)
        let unsafe = ASCredentialServiceIdentifier(identifier: "http://login.example.test", type: .URL)
        #expect(FillRequest.oneTimeCodes(for: []) == nil)
        #expect(FillRequest.oneTimeCodes(for: [unsafe, parent]) == nil)
        let request = try #require(FillRequest.oneTimeCodes(for: [url, parent]))
        #expect(request.canAutoVerify)
        #expect(request.passwordHost == nil)
        let code = VaultCredential(recordID: "first", domain: site, username: "alice", kind: .oneTimeCode)
        let second = VaultCredential(recordID: "second", domain: site, username: "bob", kind: .oneTimeCode)
        let password = value()
        let others = [
            password, value("key", id: id, handle: handle),
            VaultCredential(recordID: "other", domain: "example.test", username: "alice", kind: .oneTimeCode),
        ]
        #expect(request.selection(from: others) == .none)
        #expect(request.selection(from: others + [code]) == .single(code))
        #expect(request.selection(from: others + [code, second]) == .multiple([code, second]))
        #expect(request.selection(from: [code, code]) == .none)
        let passwords = try #require(FillRequest.passwords(for: [url]))
        let mixed = try #require(
            FillRequest.passkeys(domain: site, hash: hash, allowed: [], passwordServices: [url]))
        for other in [passwords, mixed] {
            #expect(other.selection(from: [password, code]) == .single(password))
        }
    }

    @Test func suggestedCodeRechecksRecordHostAndLabel() throws {
        let code = VaultCredential(recordID: "record", domain: site, username: "café", kind: .oneTimeCode)
        guard #available(macOS 15, iOS 18, *) else {
            #expect(SystemCredentialIndex.identity(for: code) == nil)
            return
        }
        let identity = try #require(
            SystemCredentialIndex.identity(for: code) as? ASOneTimeCodeCredentialIdentity)
        #expect(identity.label == code.username)
        #expect(identity.serviceIdentifier.type == .domain)
        #expect(identity.serviceIdentifier.identifier == site)
        #expect(identity.recordIdentifier == code.recordID)
        let native = ASOneTimeCodeCredentialRequest(credentialIdentity: identity)
        let request = try #require(FillRequest.selected(native))
        let stale = [
            value(username: code.username),
            VaultCredential(recordID: "other", domain: site, username: code.username, kind: .oneTimeCode),
            VaultCredential(recordID: "record", domain: site, username: "cafe\u{301}", kind: .oneTimeCode),
            VaultCredential(
                recordID: "record", domain: "example.test", username: code.username, kind: .oneTimeCode),
        ]
        #expect(request.selection(from: stale) == .none)
        #expect(request.selection(from: stale + [code]) == .single(code))
    }

    @Test func suggestedPasswordMustStillMatchRecordAndExactUsername() throws {
        let service = ASCredentialServiceIdentifier(identifier: site, type: .domain)
        func selected(_ record: String?) -> FillRequest? {
            let identity = ASPasswordCredentialIdentity(
                serviceIdentifier: service, user: "café", recordIdentifier: record)
            return FillRequest.selected(ASPasswordCredentialRequest(credentialIdentity: identity))
        }
        #expect(selected(nil) == nil)
        #expect(selected("") == nil)
        let request = try #require(selected("record"))
        let password = value(username: "café")
        let stale = [value("other", username: "café"), value(username: "cafe\u{301}"), value()]
        #expect(request.canAutoVerify)
        #expect(request.selection(from: stale) == .none)
        #expect(request.selection(from: stale + [password]) == .single(password))
    }

    @Test func passkeyListRespectsRelyingPartyAndAllowList() throws {
        let key = value(id: id, handle: handle)
        let other = value("other", id: Data([4]), handle: handle)
        let keys = [
            value("password"), key, other, value("parent", domain: "example.test", id: id, handle: handle),
        ]
        let discoverable = try #require(FillRequest.passkeys(domain: site, hash: hash, allowed: []))
        #expect(discoverable.canAutoVerify)
        #expect(discoverable.passwordHost == nil)
        #expect(discoverable.selection(from: keys) == .multiple([key, other]))
        let restricted = try #require(FillRequest.passkeys(domain: site, hash: hash, allowed: [id]))
        #expect(restricted.selection(from: keys) == .single(key))
        #expect(restricted.selection(from: [other, value(id: id)]) == .none)
        #expect(FillRequest.passkeys(domain: site, hash: hash, allowed: [Data()]) == nil)
        #expect(FillRequest.passkeys(domain: site, hash: hash.dropFirst(), allowed: []) == nil)
        #expect(FillRequest.passkeys(domain: "https://" + site, hash: hash, allowed: []) == nil)
    }

    @Test func mixedListScopesPasswordsToFirstServiceAndPasskeysToRelyingParty() throws {
        let rp = "example.test"
        let url = ASCredentialServiceIdentifier(identifier: "https://\(site)/login", type: .URL)
        let parent = ASCredentialServiceIdentifier(identifier: rp, type: .domain)
        let request = try #require(
            FillRequest.passkeys(domain: rp, hash: hash, allowed: [id], passwordServices: [url, parent]))
        #expect(request.domain == rp)
        #expect(request.passwordHost == site)
        let password = value()
        let key = value("key", domain: rp, id: id, handle: handle)
        let others = [
            value("parent", domain: rp), value("wrong-rp", id: id, handle: handle),
            value("not-allowed", domain: rp, id: Data([4]), handle: handle),
        ]
        #expect(request.canAutoVerify)
        #expect(request.selection(from: others) == .none)
        #expect(request.selection(from: others + [password]) == .single(password))
        #expect(request.selection(from: others + [key]) == .single(key))
        #expect(request.selection(from: others + [password, key]) == .multiple([password, key]))

        let unsafe = ASCredentialServiceIdentifier(identifier: "http://\(site)", type: .URL)
        let passkeysOnly = try #require(
            FillRequest.passkeys(domain: rp, hash: hash, allowed: [id], passwordServices: [unsafe, parent]))
        #expect(passkeysOnly.passwordHost == nil)
        #expect(passkeysOnly.selection(from: others + [password, key]) == .single(key))
    }

    @Test func suggestedPasskeyBindsIDHandleUserAndRecord() throws {
        let identity = ASPasskeyCredentialIdentity(
            relyingPartyIdentifier: site, userName: "alice", credentialID: id, userHandle: handle,
            recordIdentifier: "record")
        let native = ASPasskeyCredentialRequest(
            credentialIdentity: identity, clientDataHash: hash, userVerificationPreference: .required,
            supportedAlgorithms: [.ES256])
        #expect(FillRequest.registration(native) == nil)
        let request = try #require(FillRequest.selected(native))
        let key = value(id: id, handle: handle)
        let stale = [
            value("other", id: id, handle: handle), value(username: "bob", id: id, handle: handle),
            value(id: Data([9]), handle: handle), value(id: id, handle: Data([9])), value(),
        ]
        #expect(request.canAutoVerify)
        #expect(request.selection(from: stale) == .none)
        #expect(request.selection(from: stale + [key]) == .single(key))
        #expect(request.selection(from: [key, key]) == .none)
    }

    @available(macOS 15, iOS 18, *)
    private final class Registration: ASPasskeyCredentialRequest {
        override var excludedCredentials: [ASAuthorizationPlatformPublicKeyCredentialDescriptor]? {
            [ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: Data([5]))]
        }
    }

    @Test func registrationPreservesExclusionsAndRequiresSupportedAlgorithm() throws {
        guard #available(macOS 15, iOS 18, *) else { return }
        let identity = ASPasskeyCredentialIdentity(
            relyingPartyIdentifier: site, userName: "alice", credentialID: Data(), userHandle: handle)
        func registration(_ algorithms: [ASCOSEAlgorithmIdentifier]) -> ASPasskeyCredentialRequest {
            Registration(
                credentialIdentity: identity, clientDataHash: hash, userVerificationPreference: .required,
                supportedAlgorithms: algorithms,
                extensionInput: Optional<ASPasskeyRegistrationCredentialExtensionInput>.none)
        }
        #expect(FillRequest.registration(registration([])) == nil)
        let native = registration([.ES256])
        #expect(FillRequest.selected(native) == nil)
        let request = try #require(FillRequest.registration(native))
        #expect(request.domain == site)
        #expect(!request.canAutoVerify)
        #expect(request.passwordHost == nil)
        #expect(request.selection(from: [value(), value("key", id: id, handle: handle)]) == .none)
        guard case .registration(let challenge, let user, let userHandle, let excluded) = request.kind else {
            Issue.record("Expected a registration request")
            return
        }
        #expect(challenge == hash)
        #expect(user == "alice")
        #expect(userHandle == handle)
        #expect(excluded == [Data([5])])
    }
}
