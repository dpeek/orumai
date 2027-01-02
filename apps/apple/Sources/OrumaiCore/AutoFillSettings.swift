import AuthenticationServices
import Foundation
import Observation

protocol AutoFillAPI: Sendable {
    func browserSession(_ credential: BrowserCredential) async throws -> AccountSession
    func snapshot(session: AccountSession) async throws -> (session: AccountSession, data: Data)
}

extension OrumaiAPI: AutoFillAPI {}

/// WebKit is the only item browser. This controller observes its account
/// and manages the provider's enrollment. It never retains a vault snapshot.
@MainActor @Observable
public final class AutoFillSettings {
    public var email: String? { session?.email }
    public var enrolled: Bool { enrollment != nil }
    public var method: DeviceMethod? { enrollment?.method ?? device?.method }
    public var isBusy: Bool { checking || removals > 0 || operation != nil }
    public private(set) var systemEnabled = false
    public private(set) var isVerifyingDevice = false
    public private(set) var accountRevision = 0
    public var message: String? {
        if removalFailed {
            return "Couldn’t confirm removal. Turn off Orumai in System Settings and try again."
        }
        if migrationFailed { return "Couldn’t remove the old local vault. Unlock your device and retry." }
        return status
    }

    private var status: String?
    private var migrationFailed = false
    private var removalFailed = false
    private var removals = 0

    private let read: @MainActor () async -> BrowserCredential?
    private let api: any AutoFillAPI
    private let device: (any DeviceUnlockStore)?
    private let index: any CredentialIndex
    private let systemState: @Sendable () async -> Bool
    private let removeLegacyCache: @Sendable () async throws -> Void
    private var session: AccountSession?
    private var enrollment: DeviceEnrollment?
    private var operation: Task<Void, Never>?
    private var checking = false
    @ObservationIgnored private var credential: BrowserCredential?
    @ObservationIgnored private var readID = 0
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var migrated = false

    public convenience init(browserCredential: @escaping @MainActor () async -> BrowserCredential?) {
        self.init(
            read: browserCredential, api: OrumaiAPI(), device: KeychainUnlock.installed,
            index: SystemCredentialIndex(),
            systemState: { await ASCredentialIdentityStore.shared.state().isEnabled },
            removeLegacyCache: { try await LegacyVaultCache().remove() })
    }

    init(
        read: @escaping @MainActor () async -> BrowserCredential?, api: any AutoFillAPI,
        device: (any DeviceUnlockStore)?, index: any CredentialIndex,
        systemState: @escaping @Sendable () async -> Bool,
        removeLegacyCache: @escaping @Sendable () async throws -> Void
    ) {
        self.read = read
        self.api = api
        self.device = device
        self.index = index
        self.systemState = systemState
        self.removeLegacyCache = removeLegacyCache
    }

    // Some WebKit releases omit deletion notifications. While the app
    // is active, compare locally and only revalidate an actual change.
    public func checkForSignOut(showSettings: Bool) async {
        guard let previous = credential else { return }
        let current = await read()
        guard !Task.isCancelled, previous == credential, current != previous else { return }
        await refreshAccount(showSettings: showSettings)
    }

    /// Cookie changes must take effect even while Settings is closed. A late
    /// WebKit read or server reply must never restore the previous login.
    public func refreshAccount(showSettings: Bool = true) async {
        readID &+= 1
        let request = readID
        let current = await read()
        guard readID == request else { return }
        checking = true
        defer { if readID == request { checking = false } }
        let changed = credential != current
        if changed {
            let replacing = credential != nil
            credential = current
            resetAccount()
            if replacing { await removeEnrollment() }
        }
        guard readID == request, operation == nil || changed else { return }
        status = nil

        // A previous version stored an independent offline index and account.
        // Delete it without reading it or touching the separate AutoFill key.
        if !migrated {
            do {
                try await removeLegacyCache()
                migrated = true
                migrationFailed = false
            } catch {
                migrationFailed = true
            }
        }
        guard readID == request else { return }
        if showSettings {
            let enabled = await systemState()
            guard readID == request else { return }
            systemEnabled = enabled
        }
        do {
            if removalFailed { await removeEnrollment() }
            guard readID == request, !removalFailed else { return }
            var saved = try device?.current()
            // A private, non-AutoFill unlock from the old window has no
            // remaining consumer. Never upgrade it to provider access.
            if let old = saved, current == nil || !old.autoFill || old.expiresAt <= Date() {
                await removeEnrollment()
                guard readID == request else { return }
                saved = nil
            }
            guard let current, showSettings || saved != nil || session != nil else { return }
            let verified = try await api.browserSession(current)
            guard readID == request else { return }
            guard current.matches(verified) else { throw APIError.unauthorized }
            if let saved, !saved.matches(verified) {
                await removeEnrollment()
            } else {
                enrollment = saved
            }
            guard readID == request else { return }
            session = verified
            scheduleExpiry(verified.expiresAt)
        } catch APIError.unauthorized {
            if readID == request { await invalidate() }
        } catch APIError.forbidden {
            if readID == request { await invalidate() }
        } catch {
            guard readID == request else { return }
            status = "Couldn’t check AutoFill. Check your connection and try again."
        }
    }

    private func scheduleExpiry(_ date: Date) {
        expiry?.cancel()
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, date.timeIntervalSinceNow)))
            guard !Task.isCancelled, let self else { return }
            await invalidate()
        }
    }

    private func resetAccount() {
        accountRevision &+= 1
        expiry?.cancel()
        operation?.cancel()
        session = nil
        enrollment = nil
        status = nil
    }

    private func invalidate() async {
        resetAccount()
        await removeEnrollment()
        if status == nil { status = "Sign in to Orumai again." }
    }

    private func removeEnrollment() async {
        removals += 1
        defer { removals -= 1 }
        enrollment = nil
        let removal = Result { try device?.clear() }
        do {
            try await index.replace([])
            _ = try removal.get()
            removalFailed = false
        } catch {
            removalFailed = true
        }
    }

    public func cancelOperation() {
        operation?.cancel()
    }

    public func disable() async {
        guard !isBusy else { return }
        status = nil
        await removeEnrollment()
    }

    public func enable(password: String) async {
        guard !password.isEmpty, !enrolled else { return }
        await perform(password: password)
    }

    public func refreshSuggestions() async {
        guard enrolled else { return }
        await perform(password: nil)
    }

    private func perform(password: String?) async {
        guard !isBusy, !removalFailed, let session, let device, let method else { return }
        let revision = accountRevision
        status = nil
        let task = Task {
            do {
                try await checkSession(session)
                let result = try await api.snapshot(session: session)
                try await checkSession(session)
                guard result.session == session else { throw APIError.unauthorized }
                let snapshot = try VaultSnapshot(data: result.data)
                let active: DeviceEnrollment
                let credentials: [VaultCredential]
                if let password {
                    active = DeviceEnrollment(
                        method: method, autoFill: true, session: session, snapshot: snapshot)
                    var prepared = try await Self.prepare(snapshot, password: password)
                    defer { prepared.key.resetBytes(in: prepared.key.indices) }
                    credentials = prepared.identities
                    try await checkSession(session)
                    isVerifyingDevice = true
                    try await device.enable(
                        DeviceSecret(enrollment: active, key: prepared.key, session: session))
                    isVerifyingDevice = false
                    do {
                        try await checkSession(session)
                        guard try device.current() == active else { throw DeviceAccessError.stale }
                    } catch {
                        if (try? device.current()) == active { await removeEnrollment() }
                        throw error
                    }
                    enrollment = active
                } else {
                    guard let existing = enrollment, existing.matches(session, snapshot) else {
                        throw DeviceAccessError.stale
                    }
                    active = existing
                    isVerifyingDevice = true
                    let secret = try await device.read(existing)
                    isVerifyingDevice = false
                    guard secret.session == session, secret.enrollment == existing else {
                        throw DeviceAccessError.stale
                    }
                    credentials = try await Self.identities(snapshot, key: secret.key)
                }
                try await checkSession(session)
                let enabled = await systemState()
                try await checkSession(session)
                systemEnabled = enabled
                guard enabled else { return }
                try await index.publish(credentials, enrollment: active, store: device)
                try await checkSession(session)
                status = "Suggestions updated."
            } catch {
                guard revision == accountRevision, !Task.isCancelled else { return }
                switch error {
                case APIError.unauthorized, APIError.forbidden:
                    await invalidate()
                case APIError.vaultNotConfigured:
                    await removeEnrollment()
                    status = "Set up your vault in Orumai first."
                case VaultError.invalidPassword:
                    status = "Check your master password and try again."
                case DeviceAccessError.stale:
                    await removeEnrollment()
                    status = "Your vault or account changed. Set up AutoFill again."
                default:
                    status =
                        enrolled
                        ? "Couldn’t refresh suggestions. Check your connection and AutoFill settings."
                        : "Couldn’t finish setup. Check your connection and approve the device prompt."
                }
            }
        }
        operation = task
        await task.value
        isVerifyingDevice = false
        operation = nil
    }

    private func checkSession(_ expected: AccountSession) async throws {
        try Task.checkCancellation()
        let current = await read()
        try Task.checkCancellation()
        guard expected == session, current?.matches(expected) == true else { throw APIError.unauthorized }
    }

    private nonisolated static func prepare(_ snapshot: VaultSnapshot, password: String) async throws
        -> (key: Data, identities: [VaultCredential])
    {
        var key = try snapshot.unlockKey(password: password)
        defer { key.resetBytes(in: key.indices) }
        return (key, try snapshot.credentials(key: key))
    }

    private nonisolated static func identities(_ snapshot: VaultSnapshot, key: Data) async throws
        -> [VaultCredential]
    {
        try snapshot.credentials(key: key)
    }
}
