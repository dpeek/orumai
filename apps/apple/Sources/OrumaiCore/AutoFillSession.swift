import AuthenticationServices
import Foundation

// Only identity metadata is sent to the system. A suggestion is never used
// as proof that a credential still exists or is authorized for a request.
protocol CredentialIndex: Sendable {
    func replace(_ credentials: [VaultCredential]) async throws
}

extension CredentialIndex {
    // Publishing can race a sign-out in the other process. Never leave a late
    // write from a revoked enrollment in the system's suggestion store.
    func publish(
        _ credentials: [VaultCredential], enrollment: DeviceEnrollment, store: any DeviceUnlockStore
    ) async throws {
        try Task.checkCancellation()
        guard enrollment.autoFill, enrollment.expiresAt > Date(), try store.current() == enrollment else {
            throw DeviceAccessError.stale
        }
        try await replace(credentials)
        guard enrollment.expiresAt > Date(), (try? store.current()) == enrollment else {
            try? await replace([])
            throw DeviceAccessError.stale
        }
        try Task.checkCancellation()
    }
}

struct SystemCredentialIndex: CredentialIndex {
    static func identity(for value: VaultCredential) -> (any ASCredentialIdentity)? {
        switch value.kind {
        case .passkey(let id, let handle):
            return ASPasskeyCredentialIdentity(
                relyingPartyIdentifier: value.domain, userName: value.username, credentialID: id,
                userHandle: handle, recordIdentifier: value.recordID)
        case .password:
            return ASPasswordCredentialIdentity(
                serviceIdentifier: ASCredentialServiceIdentifier(identifier: value.domain, type: .domain),
                user: value.username, recordIdentifier: value.recordID)
        case .oneTimeCode:
            guard #available(macOS 15, iOS 18, *) else { return nil }
            return ASOneTimeCodeCredentialIdentity(
                serviceIdentifier: ASCredentialServiceIdentifier(identifier: value.domain, type: .domain),
                label: value.username, recordIdentifier: value.recordID)
        }
    }

    func replace(_ credentials: [VaultCredential]) async throws {
        let store = ASCredentialIdentityStore.shared
        guard await store.state().isEnabled else {
            // The OS empties our store when the provider is disabled.
            if credentials.isEmpty { return }
            throw DeviceAccessError.disabled
        }
        try await store.replaceCredentialIdentities(credentials.compactMap(Self.identity))
    }
}

// A single invocation of the system provider. Authenticate before contacting
// the server. Recheck enrollment on return from any suspension, and use the
// result once. The extension fetches a fresh snapshot for every request.
public actor AutoFillSession {
    private struct Grant {
        let secret: DeviceSecret
        let snapshot: VaultSnapshot
        let credentials: [VaultCredential]
        let deadline: ContinuousClock.Instant
    }
    private let store: (any DeviceUnlockStore)?
    private let index: any CredentialIndex
    private let api: OrumaiAPI
    private var started = false
    private var cancelled = false
    private var grant: Grant?
    private var timeout: Task<Void, Never>?

    public init() {
        store = KeychainUnlock.installed
        api = OrumaiAPI()
        index = SystemCredentialIndex()
    }

    init(store: any DeviceUnlockStore, api: OrumaiAPI, index: any CredentialIndex) {
        self.store = store
        self.api = api
        self.index = index
    }

    public func cancel() {
        cancelled = true
        grant = nil
        timeout?.cancel()
        timeout = nil
    }

    private func check(_ enrollment: DeviceEnrollment) throws {
        try Task.checkCancellation()
        guard !cancelled, enrollment.autoFill, enrollment.expiresAt > Date(),
            try store?.current() == enrollment
        else { throw DeviceAccessError.stale }
    }

    private func refresh(_ secret: DeviceSecret) async throws -> Grant {
        try check(secret.enrollment)
        guard let session = secret.session else { throw DeviceAccessError.disabled }
        let response = try await api.snapshot(session: session)
        try check(secret.enrollment)
        let snapshot = try VaultSnapshot(data: response.data)
        guard secret.enrollment.matches(response.session, snapshot) else { throw DeviceAccessError.stale }
        let credentials = try snapshot.credentials(key: secret.key)
        try check(secret.enrollment)
        return Grant(
            secret: secret, snapshot: snapshot, credentials: credentials,
            deadline: .now + .seconds(60))
    }

    public func unlock() async throws -> [VaultCredential] {
        guard !started, !cancelled, let store, let enrollment = try store.current(), enrollment.autoFill
        else { throw DeviceAccessError.disabled }
        started = true
        try check(enrollment)
        let value = try await store.read(enrollment)
        guard value.enrollment == enrollment else { throw DeviceAccessError.stale }
        let authorized = try await refresh(value)
        // A verified read also picks up edits made on the web. Suggestions are
        // optional, but a cancelled request or revoked enrollment must still fail.
        try? await index.publish(authorized.credentials, enrollment: enrollment, store: store)
        try check(enrollment)
        guard authorized.deadline > .now else { throw DeviceAccessError.stale }
        grant = authorized
        let deadline = authorized.deadline
        timeout = Task { [weak self] in
            try? await Task.sleep(until: deadline, clock: .continuous)
            if !Task.isCancelled { await self?.cancel() }
        }
        return authorized.credentials
    }

    private func take(_ credential: VaultCredential? = nil) throws -> Grant {
        guard let value = grant else { throw DeviceAccessError.disabled }
        grant = nil
        timeout?.cancel()
        timeout = nil
        try check(value.secret.enrollment)
        guard value.deadline > .now, credential.map(value.credentials.contains) ?? true else {
            throw DeviceAccessError.stale
        }
        return value
    }

    public func password(for credential: VaultCredential) async throws -> String {
        let value = try take(credential)
        let password = try value.snapshot.password(key: value.secret.key, credential: credential)
        try check(value.secret.enrollment)
        return password
    }

    public func oneTimeCode(for credential: VaultCredential) async throws -> String {
        let value = try take(credential)
        let token = try value.snapshot.totp(key: value.secret.key, credential: credential)
        // Avoid handing the site a nearly expired code. Recheck authorization
        // after waiting, and use the wall clock at delivery, not at unlock.
        let period = Double(token.period)
        let remaining = period - Date().timeIntervalSince1970.truncatingRemainder(dividingBy: period)
        if period >= 10 && remaining < 2 {
            try await Task.sleep(for: .seconds(remaining))
        }
        try check(value.secret.enrollment)
        guard value.deadline > .now else { throw DeviceAccessError.stale }
        return try token.code(at: Date())
    }

    public func assertion(for credential: VaultCredential, clientDataHash: Data) async throws
        -> (authenticatorData: Data, signature: Data)
    {
        let value = try take(credential)
        let assertion = try value.snapshot.assertion(
            key: value.secret.key, credential: credential, clientDataHash: clientDataHash)
        try check(value.secret.enrollment)
        return assertion
    }

    public func register(domain: String, username: String, userHandle: Data, excluded: [Data]) async throws
        -> (credentialID: Data, attestation: Data)
    {
        let value = try take()
        let secret = value.secret
        guard let store, let session = secret.session else { throw DeviceAccessError.disabled }
        let registration = try value.snapshot.registration(
            key: secret.key, domain: domain,
            username: username, userHandle: userHandle, excluded: excluded)
        try check(secret.enrollment)
        try await api.importPasskey(registration.body, session: session)
        // Don't report a backed-up credential until we can retrieve and open
        // it through the same production API used by a second device.
        let confirmed = try await refresh(secret)
        guard
            let recovered = confirmed.credentials.first(where: {
                $0.domain == domain && $0.username == username && $0.userHandle == userHandle
                    && $0.credentialID == registration.credentialID
            })
        else { throw DeviceAccessError.unconfirmed }
        try confirmed.snapshot.confirmRegistration(
            key: secret.key, credential: recovered,
            attestation: registration.attestation)
        try check(secret.enrollment)
        try await index.publish(confirmed.credentials, enrollment: secret.enrollment, store: store)
        try check(secret.enrollment)
        return (registration.credentialID, registration.attestation)
    }
}
