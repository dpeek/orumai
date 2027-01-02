import CryptoKit
import Foundation
import Testing

@testable import OrumaiCore

private let session = AccountSession(
    accountID: "owner", email: "fixture@orumai.test",
    expiresAt: Date().addingTimeInterval(3600), cookieValue: String(repeating: "z", count: 43))

private actor LegacyCache {
    private(set) var saved: Data? = VaultFixture.data
    func clear() { saved = nil }
}

private actor Suggestions: CredentialIndex {
    private(set) var publications = 0
    private(set) var last: [VaultCredential]?
    func replace(_ credentials: [VaultCredential]) {
        last = credentials
        publications += 1
    }
}

private struct TestPublication: CredentialIndex {
    let write: @Sendable ([VaultCredential]) async throws -> Void
    func replace(_ credentials: [VaultCredential]) async throws { try await write(credentials) }
}

private final class TestDevice: DeviceUnlockStore, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: DeviceSecret?
    private var denied = false
    let method: DeviceMethod?

    init(method: DeviceMethod = .faceID) { self.method = method }

    var value: DeviceSecret? { lock.withLock { stored } }
    func current() -> DeviceEnrollment? { value?.enrollment }
    func enable(_ value: DeviceSecret) async throws {
        try lock.withLock {
            if denied { throw CancellationError() }
            stored = value
        }
    }
    func read(_ enrollment: DeviceEnrollment) async throws -> DeviceSecret {
        try lock.withLock {
            guard !denied, let stored, stored.enrollment == enrollment else { throw CancellationError() }
            return stored
        }
    }
    func deny() { lock.withLock { denied = true } }
    func clear() { lock.withLock { stored = nil } }
}

private func liveLogin(key: Data, password: String, totp: String? = nil) throws -> Data {
    let original = try VaultSnapshot(data: VaultFixture.data)
    typealias Object = [String: Any]
    let itemKey = try original.items[0].open(using: original.userKey(key))
    let url = "https://login.example.test"
    let checksum = Data(SHA256.hash(data: Data(url.utf8))).base64EncodedString()
    var login: Object = [
        "username": try itemKey.seal(session.email), "password": try itemKey.seal(password),
        "uris": [["uri": try itemKey.seal(url), "uriChecksum": try itemKey.seal(checksum)]],
    ]
    if let totp { login["totp"] = try itemKey.seal(totp) }
    var vault = try #require(JSONSerialization.jsonObject(with: VaultFixture.data) as? Object)
    var items = try #require(vault["items"] as? [Object])
    items[0]["details"] = ["credentials": login]
    vault["items"] = items
    return try JSONSerialization.data(withJSONObject: vault)
}

private actor SettingsServer: AutoFillAPI {
    var systemEnabled = true
    var error: APIError?
    func fail(_ value: APIError?) { error = value }
    var data = VaultFixture.data
    private(set) var downloads = 0

    func setSystemEnabled(_ enabled: Bool) { systemEnabled = enabled }
    func update(_ value: Data) { data = value }
    func browserSession(_ credential: BrowserCredential) throws -> AccountSession {
        if let error { throw error }
        guard credential.matches(session) else { throw APIError.unauthorized }
        return session
    }
    func snapshot(session: AccountSession) -> (session: AccountSession, data: Data) {
        downloads += 1
        return (session, data)
    }
}

@MainActor
struct AutoFillEnrollmentTests {
    #if os(iOS)
    private let device = TestDevice(method: .faceID)
    #else
    private let device = TestDevice(method: .touchID)
    #endif
    private let index = Suggestions()
    private let server = SettingsServer()

    private func settings() -> AutoFillSettings {
        let browser = BrowserCredential(
            cookieValue: session.cookieValue, origin: session.origin, expiresAt: session.expiresAt)
        return AutoFillSettings(
            read: { browser }, api: server, device: device, index: index,
            systemState: { [server] in await server.systemEnabled }, removeLegacyCache: {})
    }

    @Test(arguments: [true, false])
    func migratesOldSnapshotWithoutUpgradingConsent(autoFill: Bool) async throws {
        let legacy = LegacyCache()
        let vault = try VaultSnapshot(data: VaultFixture.data)
        let marker = DeviceEnrollment(
            method: try #require(device.method), autoFill: autoFill, session: session, snapshot: vault)
        try await device.enable(
            DeviceSecret(
                enrollment: marker, key: vault.unlockKey(password: VaultFixture.password), session: session))
        let cookie = BrowserCredential(
            cookieValue: session.cookieValue, origin: session.origin, expiresAt: session.expiresAt)
        let model = AutoFillSettings(
            read: { cookie }, api: server, device: device, index: index,
            systemState: { true }, removeLegacyCache: { await legacy.clear() })
        await model.refreshAccount(showSettings: false)
        await model.refreshAccount()
        #expect(await legacy.saved == nil)
        #expect(model.enrolled == autoFill)
        #expect(device.value?.enrollment == (autoFill ? marker : nil))
        #expect(await server.downloads == 0)
    }

    @Test func firstLaunchWithoutWebSessionRetiresStandaloneLogin() async throws {
        // The previous iPhone app could be enrolled while its Safari sheet and
        // the new app-owned WebKit store had no matching session.
        let legacy = LegacyCache()
        let snapshot = try VaultSnapshot(data: VaultFixture.data)
        let marker = DeviceEnrollment(
            method: try #require(device.method), autoFill: true, session: session, snapshot: snapshot)
        try await device.enable(
            DeviceSecret(
                enrollment: marker, key: snapshot.unlockKey(password: VaultFixture.password),
                session: session))
        await index.replace([
            VaultCredential(
                recordID: "old", domain: "login.example.test", username: session.email,
                kind: .password)
        ])
        var cookie: BrowserCredential?
        let model = AutoFillSettings(
            read: { cookie }, api: server, device: device, index: index,
            systemState: { true }, removeLegacyCache: { await legacy.clear() })
        await model.refreshAccount(showSettings: false)
        #expect(await legacy.saved == nil)
        #expect(device.value == nil && !model.enrolled && model.email == nil)
        #expect(await index.last?.isEmpty == true)
        // Even a subsequent sign-in to the same account requires fresh consent.
        cookie = BrowserCredential(
            cookieValue: session.cookieValue, origin: session.origin, expiresAt: session.expiresAt)
        await model.refreshAccount()
        #expect(model.email == session.email && !model.enrolled && device.value == nil)
        #expect(await server.downloads == 0)
    }

    enum Change: CaseIterable { case logout, replacement, shorterLifetime, serverRevocation }

    @Test(arguments: Change.allCases)
    func accountChangeRemovesAutoFillWhileSettingsIsClosed(_ change: Change) async throws {
        let cookie = BrowserCredential(
            cookieValue: session.cookieValue, origin: session.origin, expiresAt: session.expiresAt)
        var current: BrowserCredential? = cookie
        let model = AutoFillSettings(
            read: { current }, api: server, device: device, index: index,
            systemState: { true }, removeLegacyCache: {})
        await model.refreshAccount()
        await model.enable(password: VaultFixture.password)
        try #require(model.enrolled && device.value != nil)
        switch change {
        case .logout: current = nil
        case .replacement:
            current = BrowserCredential(
                cookieValue: String(repeating: "x", count: 43),
                origin: cookie.origin, expiresAt: cookie.expiresAt)
        case .shorterLifetime:
            current = BrowserCredential(
                cookieValue: cookie.cookieValue,
                origin: cookie.origin, expiresAt: cookie.expiresAt.addingTimeInterval(-120))
        case .serverRevocation: await server.fail(.unauthorized)
        }
        await model.refreshAccount(showSettings: false)
        #expect(!model.enrolled && device.value == nil && model.email == nil)
        #expect(await index.last?.isEmpty == true)
        #expect(await server.downloads == 1)
        current = cookie
        await server.fail(nil)
        await model.refreshAccount()
        #expect(model.email == session.email && !model.enrolled && device.value == nil)
    }

    @Test func transientFailureDoesNotRevokeEnrollmentAndRetryClearsWarning() async throws {
        let model = settings()
        await model.refreshAccount()
        await model.enable(password: VaultFixture.password)
        let marker = try #require(device.value?.enrollment)
        await server.fail(.unavailable)
        await model.refreshAccount()
        #expect(model.message != nil && device.value?.enrollment == marker)
        await server.fail(nil)
        await model.refreshAccount()
        #expect(model.message == nil && model.enrolled && device.value?.enrollment == marker)
        #expect(await server.downloads == 1)
    }

    @Test func lateBrowserReadCannotRestoreSignedOutAccount() async throws {
        var hold: CheckedContinuation<BrowserCredential?, Never>?
        var first = true
        let model = AutoFillSettings(
            read: {
                if !first { return nil }
                first = false
                return await withCheckedContinuation { hold = $0 }
            }, api: server, device: device, index: index, systemState: { true }, removeLegacyCache: {})
        let opening = Task { await model.refreshAccount() }
        let deadline = ContinuousClock.now + .seconds(2)
        while hold == nil && ContinuousClock.now < deadline { await Task.yield() }
        let delayed = try #require(hold)
        await model.refreshAccount()
        delayed.resume(
            returning: BrowserCredential(
                cookieValue: session.cookieValue, origin: session.origin, expiresAt: session.expiresAt))
        await opening.value
        #expect(model.email == nil && !model.isBusy && model.systemEnabled)
        #expect(await server.downloads == 0)
    }

    @Test func setupRequiresMasterPasswordAndDeviceApproval() async {
        let model = settings()
        await model.refreshAccount()
        #expect(model.email == session.email && model.method == device.method)
        #expect(await server.downloads == 0)
        await model.enable(password: "incorrect")
        #expect(!model.enrolled && device.value == nil && model.message != nil)
        device.deny()
        await model.enable(password: VaultFixture.password)
        #expect(!model.enrolled && device.value == nil && !model.isVerifyingDevice && !model.isBusy)
        #expect(await index.publications == 0)
    }

    @Test func setupWhileSystemProviderIsOffThenRefreshFillAndDisable() async throws {
        await server.setSystemEnabled(false)
        let first = settings()
        await first.refreshAccount()
        await first.enable(password: VaultFixture.password)
        let secret = try #require(device.value)
        #expect(first.enrolled && !first.systemEnabled && secret.session == session)
        #expect(await index.publications == 0)

        // No cached snapshot or master password is provided to the new controller.
        await server.setSystemEnabled(true)
        await server.update(try liveLogin(key: secret.key, password: "before"))
        let reopened = settings()
        await reopened.refreshAccount()
        try #require(reopened.enrolled && reopened.systemEnabled)
        await reopened.refreshSuggestions()
        let suggestion = try #require(await index.last?.first)
        #expect(suggestion.domain == "login.example.test" && suggestion.username == session.email)

        // A later web edit must be present in the fill, even without another settings refresh.
        await server.update(try liveLogin(key: secret.key, password: "after"))
        let api = OrumaiAPI(origin: OrumaiAPI.production) { [server] request in
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: nil,
                headerFields: ["Content-Type": "application/json"])!
            return (await server.data, response)
        }
        let provider = AutoFillSession(store: device, api: api, index: index)
        #expect(try await provider.unlock() == [suggestion])
        #expect(try await provider.password(for: suggestion) == "after")

        await reopened.disable()
        #expect(!reopened.enrolled && device.value == nil && reopened.email == session.email)
        #expect(await index.last?.isEmpty == true)
        let disabled = AutoFillSession(store: device, api: api, index: index)
        await #expect(throws: DeviceAccessError.disabled) { try await disabled.unlock() }
    }

    @Test func refreshInvalidatesRewrappedVault() async throws {
        let model = settings()
        await model.refreshAccount()
        await model.enable(password: VaultFixture.password)
        try #require(model.enrolled)
        typealias Object = [String: Any]
        var vault = try #require(JSONSerialization.jsonObject(with: VaultFixture.data) as? Object)
        let items = try #require(vault["items"] as? [Object])
        vault["wrappedKey"] = items[0]["wrappedKey"]
        await server.update(try JSONSerialization.data(withJSONObject: vault))
        await model.refreshSuggestions()
        #expect(!model.enrolled && device.value == nil && model.message != nil)
        #expect(await index.last?.isEmpty == true)
        #expect(await index.publications == 2)
    }
}

@MainActor
struct DeviceUnlockTests {
    @Test func privateLegacyUnlockHasNoProviderAccess() async throws {
        let device = TestDevice()
        let snapshot = try VaultSnapshot(data: VaultFixture.data)
        let marker = DeviceEnrollment(
            method: .faceID, autoFill: false, session: session, snapshot: snapshot)
        let secret = DeviceSecret(
            enrollment: marker, key: try snapshot.unlockKey(password: VaultFixture.password),
            session: session)
        try await device.enable(secret)
        #expect(secret.session == nil)
        let provider = AutoFillSession(
            store: device,
            api: OrumaiAPI(origin: OrumaiAPI.production) { _ in
                Issue.record("Private device unlock must never send a provider request.")
                throw APIError.unavailable
            }, index: Suggestions())
        await #expect(throws: DeviceAccessError.disabled) { try await provider.unlock() }
    }

    enum Publication: CaseIterable { case success, unavailable, signedOut, cancelled }

    @Test(arguments: Publication.allCases)
    func providerRefreshesSuggestionsFromWebEdits(publication: Publication) async throws {
        let device = TestDevice()
        let original = try VaultSnapshot(data: VaultFixture.data)
        let key = try original.unlockKey(password: VaultFixture.password)
        let enrollment = DeviceEnrollment(
            method: .touchID, autoFill: true, session: session, snapshot: original)
        try await device.enable(DeviceSecret(enrollment: enrollment, key: key, session: session))

        // The web app added a login after enrollment. Only the live response
        // contains it. The provider never receives an account cache.
        let update = try liveLogin(key: key, password: "fixture")
        let api = OrumaiAPI(origin: OrumaiAPI.production) { request in
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: nil,
                headerFields: ["Content-Type": "application/json"])!
            return (update, response)
        }
        let writes = Suggestions()
        let index = TestPublication { credentials in
            if publication == .unavailable { throw DeviceAccessError.unavailable }
            if publication == .signedOut { device.clear() }
            await writes.replace(credentials)
            if publication == .cancelled { withUnsafeCurrentTask { $0?.cancel() } }
        }
        let provider = AutoFillSession(store: device, api: api, index: index)
        let attempt = Task { try await provider.unlock() }
        switch publication {
        case .signedOut:
            await #expect(throws: DeviceAccessError.stale) { try await attempt.value }
            #expect(await writes.last?.isEmpty == true)
            #expect(await writes.publications == 2)
        case .cancelled:
            await #expect(throws: CancellationError.self) { try await attempt.value }
        case .success, .unavailable:
            let choices = try await attempt.value
            let choice = try #require(choices.first)
            #expect(choice.domain == "login.example.test")
            #expect(await writes.last == (publication == .success ? choices : nil))
            #expect(try await provider.password(for: choice) == "fixture")
        }
    }

    @Test func codeRequiresFreshSingleUseGrant() async throws {
        let device = TestDevice()
        let index = Suggestions()
        let original = try VaultSnapshot(data: VaultFixture.data)
        let key = try original.unlockKey(password: VaultFixture.password)
        let enrollment = DeviceEnrollment(
            method: .faceID, autoFill: true, session: session, snapshot: original)
        try await device.enable(DeviceSecret(enrollment: enrollment, key: key, session: session))
        let seed = "JBSWY3DPEHPK3PXP"
        let update = try liveLogin(key: key, password: "fixture", totp: seed)
        let api = OrumaiAPI(origin: OrumaiAPI.production) { request in
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: nil,
                headerFields: ["Content-Type": "application/json"])!
            return (update, response)
        }
        let provider = AutoFillSession(store: device, api: api, index: index)
        let choices = try await provider.unlock()
        let choice = try #require(choices.first { $0.kind == .oneTimeCode })
        #expect(await index.last == choices)
        let generator = try #require(TOTP(seed))
        let before = try generator.code(at: Date())
        let code = try await provider.oneTimeCode(for: choice)
        let after = try generator.code(at: Date())
        #expect([before, after].contains(code))
        await #expect(throws: DeviceAccessError.disabled) { try await provider.oneTimeCode(for: choice) }

        let revoked = AutoFillSession(store: device, api: api, index: index)
        _ = try await revoked.unlock()
        device.clear()
        await #expect(throws: DeviceAccessError.stale) { try await revoked.oneTimeCode(for: choice) }
    }

    @Test func providerRejectsCancelledAndStaleRequests() async throws {
        let device = TestDevice()
        let index = Suggestions()
        let snapshot = try VaultSnapshot(data: VaultFixture.data)
        let marker = DeviceEnrollment(
            method: .faceID, autoFill: true, session: session, snapshot: snapshot)
        try await device.enable(
            DeviceSecret(
                enrollment: marker, key: snapshot.unlockKey(password: VaultFixture.password),
                session: session))
        let api = OrumaiAPI(origin: OrumaiAPI.production) { request in
            let response = HTTPURLResponse(
                url: request.url!, statusCode: 200, httpVersion: nil,
                headerFields: ["Content-Type": "application/json"])!
            return (VaultFixture.data, response)
        }
        let cancelled = AutoFillSession(store: device, api: api, index: index)
        await cancelled.cancel()
        await #expect(throws: DeviceAccessError.self) { try await cancelled.unlock() }
        let active = AutoFillSession(store: device, api: api, index: index)
        _ = try await active.unlock()
        await #expect(throws: DeviceAccessError.self) { try await active.unlock() }
        device.clear()
        await #expect(throws: DeviceAccessError.self) {
            try await active.register(
                domain: "login.orumai.test", username: "fixture", userHandle: Data([1]), excluded: [])
        }
    }

    #if targetEnvironment(simulator)
    @Test func installedKeychainGroupIsReachable() throws {
        try #require(ProcessInfo.processInfo.environment["ORUMAI_UNIT_TEST_HOST"] == "1")
        let configured = try #require(KeychainUnlock.installed)
        let store = KeychainUnlock(group: configured.group, service: "app.orumai.tests." + UUID().uuidString)
        #expect(try store.current() == nil)
        try store.clear()
    }

    // Run only with a disposable Face ID simulator and an operator present.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["ORUMAI_TEST_FACE_ID"] == "1"))
    func interactiveFaceID() async throws {
        try #require(ProcessInfo.processInfo.environment["ORUMAI_UNIT_TEST_HOST"] == "1")
        let config = try #require(KeychainUnlock.installed)
        let store = KeychainUnlock(group: config.group, service: "app.orumai.temp." + UUID().uuidString)
        defer { try? store.clear() }
        try #require(store.method == .faceID)
        let snapshot = try VaultSnapshot(data: VaultFixture.data)
        let enrollment = DeviceEnrollment(
            method: .faceID, autoFill: true, session: session, snapshot: snapshot)
        let secret = DeviceSecret(
            enrollment: enrollment, key: try snapshot.unlockKey(password: VaultFixture.password),
            session: session)
        print("Awaiting enrollment")
        try await store.enable(secret)
        try #require(try store.current() == enrollment)
        print("Awaiting Keychain read")
        let retrieved = try await store.read(enrollment)
        #expect(retrieved.key == secret.key && retrieved.session == session)
        try store.clear()
        #expect(try store.current() == nil)
    }
    #endif
}
