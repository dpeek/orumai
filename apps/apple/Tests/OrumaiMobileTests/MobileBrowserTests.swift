import Testing
import WebKit

@testable import OrumaiCore
@testable import OrumaiMobile

/// Use the actual iPhone host with an isolated WebKit store. No request,
/// persistent session, real provider enrollment or user interaction is needed.
@MainActor
struct MobileBrowserTests {
    private struct EmptyIndex: CredentialIndex {
        func replace(_ credentials: [VaultCredential]) async throws { #expect(credentials.isEmpty) }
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
        host.lockForBackground()
        try #require(await host.resume())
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
