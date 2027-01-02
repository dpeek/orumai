import AuthenticationServices

// Public fixture metadata only. This provider has no private key or vault.
enum TestIdentity {
    static let domain = "passkeys.orumai.test"
    static let username = "picker@orumai.test"
    static let credentialID = Data("orumai-passkey-picker-v1".utf8)

    static var entry: ASPasskeyCredentialIdentity {
        ASPasskeyCredentialIdentity(
            relyingPartyIdentifier: domain, userName: username, credentialID: credentialID,
            userHandle: Data("orumai-probe-user".utf8), recordIdentifier: "picker-v1"
        )
    }

    static func matches(_ candidate: any ASCredentialIdentity) -> Bool {
        guard let identity = candidate as? ASPasskeyCredentialIdentity else { return false }
        return identity.relyingPartyIdentifier == domain && identity.credentialID == credentialID
            && identity.userHandle == entry.userHandle && identity.userName == username
    }

    static func accepts(domain: String, allowed: [Data]) -> Bool {
        domain == Self.domain && (allowed.isEmpty || allowed.contains(credentialID))
    }

    enum Publication { case absent, published, unverified, unexpected }

    static func publication(in entries: NSArray) -> Publication {
        guard entries.count == 1 else { return entries.count == 0 ? .absent : .unexpected }
        // macOS 27.0.1 can return an object that doesn't conform to the advertised
        // protocol. Swift's typed Array traps on subscripting it, even via .first.
        guard let identity = entries.firstObject as? any ASCredentialIdentity else { return .unverified }
        return matches(identity) ? .published : .unexpected
    }

    static func publication() async -> Publication {
        // Only the probe's own store. Expect exactly one entry or an empty store.
        let entries = await ASCredentialIdentityStore.shared.credentialIdentities(
            credentialIdentityTypes: []  // ASCredentialIdentityTypesAll
        )
        return publication(in: entries as NSArray)
    }
}
