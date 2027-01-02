import AuthenticationServices
import Foundation
import os

// Compiled with the real OrumaiCore sources by scripts/bitwarden-e2e/apple-client.ts.
// Substitute the OS prompt, Keychain and suggestion store only in this binary.
private struct FixtureStore: DeviceUnlockStore {
    private let secret = OSAllocatedUnfairLock<DeviceSecret?>(initialState: nil)
    let method: DeviceMethod? = .touchID
    func current() -> DeviceEnrollment? { secret.withLock { $0?.enrollment } }
    func enable(_ value: DeviceSecret) async { secret.withLock { $0 = value } }
    func clear() { secret.withLock { $0 = nil } }
    func read(_ enrollment: DeviceEnrollment) async throws -> DeviceSecret {
        guard let value = secret.withLock({ $0 }), value.enrollment == enrollment else {
            throw DeviceAccessError.stale
        }
        return value
    }
}

private actor FixtureIndex: CredentialIndex {
    private(set) var suggestions = [VaultCredential]()
    func replace(_ credentials: [VaultCredential]) { suggestions = credentials }
}

private struct Fixture: Decodable {
    struct Code: Decodable {
        let from: TimeInterval
        let until: TimeInterval
        let value: String
    }
    let loginPassword: String
    let codeDomain: String
    let codes: [Code]
    let challenge: Data
    let registeredID: Data?
    let origin: URL
    let email: String
    let password: String
    let masterPassword: String
    let domains: [String]
    let addition: String
}

@main
private struct NativeSession {
    private enum Failure: String, Error {
        case credentials, signIn, browserSession, password, enroll, restore, offline, refresh, signOut, revoke
        case passwordFill, codeFill, registration, assertion
    }

    static func main() async {
        do {
            guard let line = readLine() else { throw Failure.credentials }
            let fixture = try JSONDecoder().decode(Fixture.self, from: Data(line.utf8))
            let proof = try await check(fixture)
            let result = try JSONEncoder().encode(proof)
            print(String(decoding: result, as: UTF8.self))
        } catch {
            // No payload, response or decoder diagnostics in the test output.
            let stage = (error as? Failure) ?? .credentials
            print("{\"failed\":\"\(stage.rawValue)\"}")
        }
    }

    private struct Proof: Encodable {
        let passed = true
        let credentialID: Data
        let attestation: Data?
        let authenticatorData: Data
        let signature: Data
    }

    @MainActor
    private static func check(_ fixture: Fixture) async throws -> Proof {
        guard let port = fixture.origin.port,
            fixture.origin.absoluteString == "http://127.0.0.1:\(port)"
        else { throw Failure.credentials }
        let api = OrumaiAPI(origin: fixture.origin)
        // Model WebKit's login with a real Worker cookie. Only the cookie is
        // handed to Settings, which must identify the account via requireSession.
        let login: AccountSession
        do {
            login = try await api.signIn(email: fixture.email, password: fixture.password)
        } catch { throw Failure.signIn }
        let cookie = BrowserCredential(
            cookieValue: login.cookieValue, origin: login.origin, expiresAt: login.expiresAt)
        let store = FixtureStore()
        let index = FixtureIndex()
        func settings() -> AutoFillSettings {
            AutoFillSettings(
                read: { cookie }, api: api, device: store, index: index,
                systemState: { true }, removeLegacyCache: {})
        }
        func provider() -> AutoFillSession { AutoFillSession(store: store, api: api, index: index) }

        let host = settings()
        await host.refreshAccount()
        guard host.email == fixture.email, host.message == nil, !host.enrolled, host.systemEnabled else {
            throw Failure.browserSession
        }
        await host.enable(password: fixture.password)
        guard !host.enrolled, host.message != nil, store.current() == nil, await index.suggestions.isEmpty
        else { throw Failure.password }
        await host.enable(password: fixture.masterPassword)
        let initial = await index.suggestions
        guard host.enrolled, let enrollment = store.current(), enrollment.autoFill,
            initial.map(\.domain).sorted() == fixture.domains.sorted()
        else { throw Failure.enroll }

        // A fresh host revalidates the browser session. The provider must
        // reject an offline request even with an existing suggestion.
        let restored = settings()
        await restored.refreshAccount(showSettings: false)
        guard restored.email == fixture.email, restored.enrolled, store.current() == enrollment else {
            throw Failure.restore
        }
        do {
            _ = try await provider().unlock()
            throw Failure.offline
        } catch APIError.unavailable {} catch { throw Failure.offline }
        guard await index.suggestions == initial else { throw Failure.offline }

        // An independent web session adds a login before the next snapshot.
        await restored.refreshSuggestions()
        guard
            await index.suggestions.map(\.domain).sorted() == (fixture.domains + [fixture.addition]).sorted()
        else { throw Failure.refresh }
        let passwordRequest = provider()
        do {
            guard
                let item = try await passwordRequest.unlock().first(where: {
                    $0.kind == .password && $0.domain == fixture.addition
                        && $0.username == "fixture@example.test"
                }),
                try await passwordRequest.password(for: item) == fixture.loginPassword
            else { throw Failure.passwordFill }
        } catch { throw Failure.passwordFill }

        // The same item publishes a password and a code. Select only the
        // code, revalidate against a fresh snapshot and consume a new grant.
        let service = ASCredentialServiceIdentifier(identifier: fixture.codeDomain, type: .domain)
        let codeRequest = provider()
        do {
            guard let request = FillRequest.oneTimeCodes(for: [service]),
                case .single(let item) = request.selection(from: initial),
                item.kind == .oneTimeCode, item.username == "fixture@example.test",
                try await request.selection(from: codeRequest.unlock()) == .single(item)
            else { throw Failure.codeFill }
            let before = Date().timeIntervalSince1970
            let code = try await codeRequest.oneTimeCode(for: item)
            let after = Date().timeIntervalSince1970
            guard
                fixture.codes.contains(where: {
                    $0.from <= after && $0.until > before && $0.value == code
                })
            else { throw Failure.codeFill }
        } catch { throw Failure.codeFill }

        let rp = "passkeys.orumai.test"
        let id: Data
        var attestation: Data?
        if let previous = fixture.registeredID {
            id = previous
        } else {
            let creation = provider()
            do {
                _ = try await creation.unlock()
                let created = try await creation.register(
                    domain: rp, username: "fixture@example.test",
                    userHandle: Data("native-user".utf8), excluded: [])
                id = created.credentialID
                attestation = created.attestation
            } catch { throw Failure.registration }
        }
        guard await index.suggestions.contains(where: { $0.domain == rp && $0.credentialID == id }) else {
            throw Failure.registration
        }
        let signIn = provider()
        let proof: Proof
        do {
            guard
                let item = try await signIn.unlock().first(where: { $0.domain == rp && $0.credentialID == id }
                )
            else { throw Failure.assertion }
            let result = try await signIn.assertion(for: item, clientDataHash: fixture.challenge)
            proof = Proof(
                credentialID: id, attestation: attestation,
                authenticatorData: result.authenticatorData, signature: result.signature)
        } catch { throw Failure.assertion }

        // Sign out in the browser. Before the host observes the change, the
        // server must reject a provider request using the old enrollment.
        do {
            try await api.signOut(session: login)
        } catch { throw Failure.signOut }
        do {
            _ = try await provider().unlock()
            throw Failure.revoke
        } catch APIError.unauthorized {} catch { throw Failure.revoke }
        await restored.refreshAccount(showSettings: false)
        guard restored.email == nil, !restored.enrolled, store.current() == nil,
            await index.suggestions.isEmpty
        else { throw Failure.revoke }
        return proof
    }
}
