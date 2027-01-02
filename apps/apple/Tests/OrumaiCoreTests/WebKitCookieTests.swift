import Testing
import WebKit

@testable import OrumaiCore

#if os(macOS)
import Network
#endif

@MainActor
private final class CookieObserver: NSObject, WKHTTPCookieStoreObserver {
    var changes = 0
    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) { changes += 1 }
}

@MainActor
struct WebKitCookieTests {
    private struct EmptyIndex: CredentialIndex {
        func replace(_ credentials: [VaultCredential]) async throws { #expect(credentials.isEmpty) }
    }

    // Exercise the production cookie format without contacting a server or
    // using either the user's default store or the app's account.
    @Test(
        .enabled(
            if: ProcessInfo.processInfo.environment["ORUMAI_UNIT_TEST_HOST"] == "1"
                || ProcessInfo.processInfo.environment["ORUMAI_TEST_WEBKIT"] == "1"))
    func accountCookieLifecycleInIsolatedWebKitStore() async throws {
        let origin = OrumaiAPI.production
        let token = String(repeating: "b", count: 43)
        let header =
            "__Host-effect-auth-session=\(token); Max-Age=3600; Path=/; Secure; HttpOnly; SameSite=Lax"
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: origin)
        let cookie = try #require(cookies.first)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        let store = web.configuration.websiteDataStore.httpCookieStore
        let observer = CookieObserver()
        store.add(observer)
        defer {
            store.remove(observer)
            withExtendedLifetime(web) {}
        }
        let settings = AutoFillSettings(
            read: { BrowserCredential.select(await store.allCookies(), origin: origin) },
            api: OrumaiAPI(origin: nil), device: nil, index: EmptyIndex(), systemState: { false },
            removeLegacyCache: {})
        await store.setCookie(cookie)
        let deadline = ContinuousClock.now + .seconds(5)
        while observer.changes == 0 && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        try #require(observer.changes > 0)
        let stored = await store.allCookies()
        let credential = BrowserCredential.select(stored, origin: origin)
        #expect(credential?.origin == origin && credential?.cookieValue == token)
        await settings.refreshAccount(showSettings: false)
        let revision = settings.accountRevision
        await settings.checkForSignOut(showSettings: false)
        #expect(settings.accountRevision == revision)
        try #require(revision > 0)

        // iOS 18.4 can delete this cookie without notifying the observer.
        // Exercise the foreground check independently of any callback.
        await store.deleteCookie(try #require(stored.first))
        await settings.checkForSignOut(showSettings: false)
        #expect(settings.accountRevision == revision + 1)
        #expect(BrowserCredential.select(await store.allCookies(), origin: origin) == nil)
    }

    #if os(macOS)
    // Use real HTTP response headers. Directly calling setCookie bypasses
    // WebKit’s rejection of the production __Host- prefix on HTTP localhost.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["ORUMAI_TEST_WEBKIT"] == "1"))
    func devSignInAndSignOutReachTheNativeObserver() async throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let server = try NWListener(using: parameters)
        defer { server.cancel() }
        server.newConnectionHandler = { connection in
            connection.start(queue: .main)
            connection.receive(minimumIncompleteLength: 16, maximumLength: 8192) { data, _, _, _ in
                guard let data else { return connection.cancel() }
                let signIn = data.starts(with: "GET /sign-in ".utf8)
                guard signIn || data.starts(with: "GET /sign-out ".utf8) else { return connection.cancel() }
                let value = signIn ? String(repeating: "a", count: 43) + "; Max-Age=3600" : "; Max-Age=0"
                let response = [
                    "HTTP/1.1 200 OK", "Connection: close", "Content-Type: text/html", "Content-Length: 2",
                    "Set-Cookie: orumai-dev-session=\(value); Path=/; Secure; HttpOnly; SameSite=Lax",
                    "", "ok",
                ].joined(separator: "\r\n")
                connection.send(
                    content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        server.start(queue: .main)
        let deadline = ContinuousClock.now + .seconds(10)
        while (server.port?.rawValue ?? 0) == 0 && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        let port = try #require(server.port)
        try #require(port != .any)
        let origin = try #require(URL(string: "http://localhost:\(port.rawValue)"))
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        let store = config.websiteDataStore.httpCookieStore
        let observer = CookieObserver()
        store.add(observer)
        defer { store.remove(observer) }

        for path in ["sign-in", "sign-out"] {
            let before = observer.changes
            web.load(URLRequest(url: origin.appending(path: path)))
            while (observer.changes == before || web.isLoading) && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            try #require(observer.changes > before)
            let cookies = await store.allCookies()
            let session = BrowserCredential.select(cookies, origin: origin)
            #expect((session != nil) == (path == "sign-in"))
            #expect(try await web.evaluateJavaScript("document.cookie") as? String == "")
        }
    }
    #endif
}
