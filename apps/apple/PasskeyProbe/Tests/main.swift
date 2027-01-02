import AuthenticationServices

func expect(_ verdict: Bool, _ name: String) {
    precondition(verdict, name)
    print("PASS", name)
}
let identity = TestIdentity.entry
let rp = "passkeys.orumai.test"
let expected = Data("orumai-passkey-picker-v1".utf8)
let other = Data("orumai-passkey-picker-v0".utf8)
expect(
    identity.relyingPartyIdentifier == rp && identity.credentialID == expected
        && identity.userName == "picker@orumai.test", "fixture contract")
expect(TestIdentity.matches(identity), "exact identity")
expect(TestIdentity.accepts(domain: rp, allowed: []), "discoverable")
expect(TestIdentity.accepts(domain: rp, allowed: [other, expected]), "mixed ID list")
expect(!TestIdentity.accepts(domain: rp, allowed: [other]), "unknown ID")
expect(!TestIdentity.accepts(domain: rp + ".invalid", allowed: [expected]), "unrelated relying party")
let badHandle = ASPasskeyCredentialIdentity(
    relyingPartyIdentifier: rp, userName: identity.userName, credentialID: expected,
    userHandle: Data("other".utf8), recordIdentifier: "picker-v1")
expect(!TestIdentity.matches(badHandle), "other user handle")
let password = ASPasswordCredentialIdentity(
    serviceIdentifier: ASCredentialServiceIdentifier(identifier: rp, type: .domain),
    user: "picker@orumai.test", recordIdentifier: nil)
expect(!TestIdentity.matches(password), "password rejected")
expect(TestIdentity.publication(in: []) == .absent, "empty probe store")
expect(TestIdentity.publication(in: [identity]) == .published, "only the test identity")
expect(TestIdentity.publication(in: [badHandle]) == .unexpected, "mismatched entry")
expect(TestIdentity.publication(in: [identity, password]) == .unexpected, "extra entry")
expect(TestIdentity.publication(in: [NSObject()]) == .unverified, "opaque system entry")
expect(TestIdentity.publication(in: [NSObject(), identity]) == .unexpected, "extra opaque entry")
