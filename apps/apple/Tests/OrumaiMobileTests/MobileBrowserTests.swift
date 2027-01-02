import Testing
import WebKit

@testable import OrumaiCore
@testable import OrumaiMobile
@testable import OrumaiUI

/// Use the actual iPhone host with an isolated WebKit store. No request,
/// persistent session, real provider enrollment or user interaction is needed.
@MainActor
@Suite(.serialized)
struct MobileBrowserTests {
    private struct EmptyIndex: CredentialIndex {
        func replace(_ credentials: [VaultCredential]) async throws { #expect(credentials.isEmpty) }
    }

    // Test-only entry into the isolated world. WKWebView.callAsyncJavaScript
    // pulls in a Swift WebKit overlay missing from the iOS 18 simulator.
    private func installScanFixture(_ body: String, in web: WKWebView) {
        web.configuration.userContentController.addUserScript(
            WKUserScript(
                source: """
                    document.addEventListener('test-scan', async () => {
                      const scanner = window.webkit.messageHandlers.scanTOTP;
                      const passed = await (async () => { \(body) })();
                      document.body.dataset.passed = String(passed);
                    }, {once: true});
                    """, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: VaultQRScanner.world))
    }

    private func scanPassed(_ web: WKWebView) async throws -> Bool {
        let deadline = ContinuousClock.now + .seconds(4)
        while ContinuousClock.now < deadline {
            if let result = try await web.evaluateJavaScript("document.body.dataset.passed") as? String {
                return result == "true"
            }
            try await Task.sleep(for: .milliseconds(20))
        }
        return false
    }

    @Test func cameraOnlyRecognizesSupportedAuthenticatorCodes() throws {
        typealias Match = MobileQRScan.Match
        let uri = "otpauth://totp/Fixture%3Aalice?secret=JBSWY3DPEHPK3PXP"
        let other = uri + "&period=45&digits=7"
        let code = try #require(TOTPQRCode(uri))
        let ignored = ["https://example.test/", "otpauth://hotp/Example?secret=MY======&counter=1"]
        #expect(Match([]) == .none)
        #expect(Match(ignored) == .unsupported)
        #expect(Match(ignored + [uri, uri]) == .single(code))
        #expect(Match([uri, other]) == .multiple)
    }

    @Test func cameraResultUsesTheOriginalMaskedFieldAndWebKitWorld() async throws {
        let scene = try #require(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: host.view.bounds, configuration: config)
        host.view.addSubview(web)
        let environment = try #require(AppleEnvironment.current)
        var requests: [Bool] = []
        let code = try #require(TOTPQRCode("otpauth://totp/Fixture?secret=JBSWY3DPEHPK3PXP"))
        _ = VaultQRScanner(webView: web, environment: environment) { replacing in
            requests.append(replacing)
            return replacing ? nil : code
        }
        installScanFixture(
            """
            const scan = \(VaultQRScanner.scanButton);
            const input = document.querySelector('input');
            const button = document.querySelector('button');
            let previews = 0;
            input.addEventListener('orumai-totp-scanned', () => previews++);
            await scan(button, scanner);
            await scan(button, scanner);
            return input.type === 'password' && input.value === '\(code.uri)' && previews === 1;
            """, in: web)
        web.loadHTMLString(
            """
            <!doctype html><form class="vault-item-form"><div class="vault-item-editor">
            <input data-orumai-totp-seed><button type="button" data-orumai-scan-totp>Scan QR code</button>
            </div></form>
            """, baseURL: environment.home.appending(path: "vault"))
        let deadline = ContinuousClock.now + .seconds(10)
        while (web.isLoading || web.url == nil) && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        let isolated = try await web.evaluateJavaScript(
            """
            document.querySelector('button').click();
            document.documentElement.hasAttribute('data-orumai-totp-scanner') &&
              !window.webkit?.messageHandlers?.scanTOTP
            """)
        #expect(isolated as? Bool == true)
        #expect(requests.isEmpty)
        _ = try await web.evaluateJavaScript("document.dispatchEvent(new Event('test-scan'))")
        #expect(try await scanPassed(web))
        #expect(requests == [false, true])
    }

    @Test func downloadsStayOnTheWorkspaceOrigin() throws {
        let environment = try #require(AppleEnvironment.current)
        for path in [
            "blob:https://orumai.app/fixture", "https://orumai.app/api/files/fixture/download",
            "https://orumai.app/api/calendar/export?calendarId=fixture",
        ] {
            let url = try #require(URL(string: path))
            #expect(MobileDownloads.accepts(url, environment: environment))
        }
        for path in [
            "blob:https://other.test/fixture", "blob:null/test", "file:///tmp/test",
            "https://orumai.app/api/auth/requireSession", "https://other.test/api/files/id/download",
        ] {
            let url = try #require(URL(string: path))
            #expect(!MobileDownloads.accepts(url, environment: environment))
        }
    }

    @Test func settingsAndBackgroundLockShareOneWorkspace() async throws {
        try #require(ProcessInfo.processInfo.environment["ORUMAI_UNIT_TEST_HOST"] == "1")
        let environment = try #require(AppleEnvironment.current)
        let settings = AutoFillSettings(
            read: { nil }, api: OrumaiAPI(origin: nil), device: nil, index: EmptyIndex(),
            systemState: { false }, removeLegacyCache: {})
        let host = MobileBrowser(environment: environment, dataStore: .nonPersistent(), settings: settings)
        let scene = try #require(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer {
            host.disconnect()
            window.isHidden = true
            window.rootViewController = nil
        }
        let web = try #require(host.view.subviews.compactMap { $0 as? WKWebView }.first)
        #if targetEnvironment(simulator)
        installScanFixture("return (await scanner.postMessage('add')) == null;", in: web)
        #endif
        web.loadHTMLString(
            """
            <!doctype html>
            <meta name="viewport" content="width=device-width">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
            <input id="draft" value="another workspace">
            <orumai-vault-reader><div class="vault-workspace">Unlocked</div></orumai-vault-reader>
            <a id="settings" target="_top" href="/app/settings/ios-autofill">AutoFill settings…</a>
            <script>
            let remembered = true;
            addEventListener("pagehide", () => {
                remembered = false;
                document.querySelector("orumai-vault-reader").innerHTML =
                    '<div class="vault-workspace" data-locked><form class="vault-access-content"></form></div>';
            });
            </script>
            """, baseURL: environment.home.appending(path: "vault"))
        let deadline = ContinuousClock.now + .seconds(10)
        while (web.isLoading || web.url == nil) && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        try #require(web.url?.path == "/app/vault")
        #expect(
            try await web.evaluateJavaScript("navigator.userAgent.includes('OrumaiMobile/1')") as? Bool
                == true)
        #if targetEnvironment(simulator)
        // The simulator has no camera. Exercise the unavailable sheet and a
        // pending native reply while the real host locks the page.
        _ = try await web.evaluateJavaScript("document.dispatchEvent(new Event('test-scan'))")
        let cameraDeadline = ContinuousClock.now + .seconds(4)
        while host.presentedViewController == nil && ContinuousClock.now < cameraDeadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(host.presentedViewController is UINavigationController)
        #endif
        host.lockForBackground()
        try #require(await host.resume())
        #if targetEnvironment(simulator)
        #expect(try await scanPassed(web))
        #expect(host.presentedViewController == nil)
        #endif
        #expect(try await web.evaluateJavaScript("!remembered") as? Bool == true)
        #expect(
            try await web.evaluateJavaScript("document.getElementById('draft').value") as? String
                == "another workspace")
        // Mirror the blob export in vault-reader.ts, including immediate revocation.
        _ = try await web.evaluateJavaScript(
            """
            (() => {
              const url = URL.createObjectURL(new Blob(["fixture"]));
              const a = document.createElement("a");
              a.download = "fixture.txt";
              a.href = url;
              a.click();
              URL.revokeObjectURL(url);
            })()
            """)
        let download = ContinuousClock.now + .seconds(6)
        while host.presentedViewController == nil && ContinuousClock.now < download {
            try await Task.sleep(for: .milliseconds(20))
        }
        try #require(host.presentedViewController is UIDocumentPickerViewController)
        let file = URL.temporaryDirectory.appending(path: "OrumaiExports/fixture.txt")
        #expect(try Data(contentsOf: file) == Data("fixture".utf8))
        host.lockForBackground()
        try #require(await host.resume())
        #expect(!FileManager.default.fileExists(atPath: file.path))
        _ = try await web.evaluateJavaScript("document.getElementById('settings').click()")
        let handoff = ContinuousClock.now + .seconds(4)
        while host.presentedViewController == nil && ContinuousClock.now < handoff {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(host.presentedViewController != nil)
        #expect(web.url?.path == "/app/vault")
    }
}
