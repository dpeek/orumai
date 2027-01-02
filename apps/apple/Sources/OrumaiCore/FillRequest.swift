import AuthenticationServices
import Foundation

/// Copy the request before showing UI. A suggested identity narrows the
/// search, but the current vault still has to match every field.
public struct FillRequest: Sendable {
    public enum Kind: Sendable {
        case password
        case oneTimeCode
        case assertion(hash: Data, allowed: Set<Data>)
        case registration(hash: Data, username: String, handle: Data, excluded: [Data])
    }

    public enum Selection: Equatable, Sendable {
        case none
        case single(VaultCredential)
        case multiple([VaultCredential])
    }

    public let domain: String
    public let kind: Kind
    public let passwordHost: String?
    private let identity: (recordID: String, username: String, handle: Data?)?

    public var canAutoVerify: Bool {
        switch kind {
        case .password, .oneTimeCode, .assertion: true
        case .registration: false
        }
    }

    private init?(
        domain: String, kind: Kind,
        passwordHost: String? = nil,
        identity: (recordID: String, username: String, handle: Data?)? = nil
    ) {
        guard VaultCredential.validDomain(domain) else { return nil }
        if let identity {
            guard !identity.recordID.isEmpty, VaultCredential.validUsername(identity.username) else {
                return nil
            }
        }
        switch kind {
        case .password:
            self.passwordHost = domain
        case .oneTimeCode:
            self.passwordHost = nil
        case .assertion(let hash, let allowed):
            guard hash.count == 32, allowed.allSatisfy({ (1...1023).contains($0.count) }) else { return nil }
            self.passwordHost = passwordHost
        case .registration(let hash, let username, let handle, let excluded):
            guard hash.count == 32, VaultCredential.validUsername(username), (1...64).contains(handle.count),
                excluded.allSatisfy({ (1...1023).contains($0.count) })
            else { return nil }
            self.passwordHost = nil
        }
        self.domain = domain
        self.kind = kind
        self.identity = identity
    }

    private static func loginDomain(_ service: ASCredentialServiceIdentifier) -> String? {
        if service.type == .URL { return VaultCredential.loginDomain(service.identifier) }
        guard service.type == .domain, service.identifier.utf8.allSatisfy({ $0 < 128 }) else { return nil }
        return service.identifier.lowercased()
    }

    public static func passwords(for services: [ASCredentialServiceIdentifier]) -> Self? {
        // Later entries can be parent domains. Don't widen an exact match or
        // turn a request without an origin into a generic vault browser.
        guard let service = services.first, let domain = loginDomain(service) else { return nil }
        return Self(domain: domain, kind: .password)
    }

    public static func oneTimeCodes(for services: [ASCredentialServiceIdentifier]) -> Self? {
        guard let service = services.first, let domain = loginDomain(service) else { return nil }
        return Self(domain: domain, kind: .oneTimeCode)
    }

    public static func passkeys(
        domain: String, hash: Data, allowed: [Data], passwordServices: [ASCredentialServiceIdentifier] = []
    ) -> Self? {
        // A combined picker can request passwords for login.example.com
        // alongside passkeys for example.com. Never widen password scope to the RP.
        Self(
            domain: domain, kind: .assertion(hash: hash, allowed: Set(allowed)),
            passwordHost: passwords(for: passwordServices)?.domain)
    }

    public static func selected(_ request: any ASCredentialRequest) -> Self? {
        guard let record = request.credentialIdentity.recordIdentifier else { return nil }
        if request.type == .password,
            let identity = request.credentialIdentity as? ASPasswordCredentialIdentity,
            let domain = loginDomain(identity.serviceIdentifier)
        {
            return Self(domain: domain, kind: .password, identity: (record, identity.user, nil))
        }
        if #available(macOS 15, iOS 18, *), request.type == .oneTimeCode,
            let identity = request.credentialIdentity as? ASOneTimeCodeCredentialIdentity,
            let domain = loginDomain(identity.serviceIdentifier)
        {
            return Self(domain: domain, kind: .oneTimeCode, identity: (record, identity.label, nil))
        }
        guard request.type == .passkeyAssertion, let passkey = request as? ASPasskeyCredentialRequest,
            let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity,
            (1...64).contains(identity.userHandle.count)
        else { return nil }
        return Self(
            domain: identity.relyingPartyIdentifier,
            kind: .assertion(hash: passkey.clientDataHash, allowed: [identity.credentialID]),
            identity: (record, identity.userName, identity.userHandle))
    }

    public static func registration(_ request: any ASCredentialRequest) -> Self? {
        // macOS 14 doesn't expose excludeCredentials. Never assume an empty list there.
        guard #available(macOS 15, iOS 18, *), request.type == .passkeyRegistration,
            let passkey = request as? ASPasskeyCredentialRequest,
            passkey.supportedAlgorithms.contains(.ES256),
            let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity
        else { return nil }
        return Self(
            domain: identity.relyingPartyIdentifier,
            kind: .registration(
                hash: passkey.clientDataHash, username: identity.userName, handle: identity.userHandle,
                excluded: passkey.excludedCredentials?.map(\.credentialID) ?? []))
    }

    public func selection(from credentials: [VaultCredential]) -> Selection {
        let choices = credentials.filter(matches)
        guard let first = choices.first else { return .none }
        if choices.count == 1 { return .single(first) }
        guard Set(choices.map(\.recordID)).count == choices.count else { return .none }
        return .multiple(choices)
    }

    private func matches(_ value: VaultCredential) -> Bool {
        guard VaultCredential.validUsername(value.username), !value.recordID.isEmpty
        else { return false }
        if let identity {
            guard value.recordID.utf8.elementsEqual(identity.recordID.utf8),
                value.username.utf8.elementsEqual(identity.username.utf8), value.userHandle == identity.handle
            else { return false }
        }
        switch value.kind {
        case .password:
            return value.domain == passwordHost
        case .oneTimeCode:
            guard case .oneTimeCode = kind else { return false }
            return value.domain == domain
        case .passkey(let id, let handle):
            guard case .assertion(_, let allowed) = kind, value.domain == domain,
                (1...1023).contains(id.count), (1...64).contains(handle.count)
            else { return false }
            return allowed.isEmpty || allowed.contains(id)
        }
    }
}
