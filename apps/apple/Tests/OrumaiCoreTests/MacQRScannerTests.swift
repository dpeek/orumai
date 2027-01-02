#if os(macOS)
import Testing
import WebKit

@testable import OrumaiCore
@testable import OrumaiUI

@MainActor
@Suite(.enabled(if: ProcessInfo.processInfo.environment["ORUMAI_TEST_WEBKIT"] == "1"))
struct MacQRScannerTests {
    // No capture permissions, real account, on-disk storage or visible windows.
    private func editor(host: String = "localhost") async throws -> WKWebView {
        let environment = try #require(
            AppleEnvironment(bundleIdentifier: "com.dpeek.orumai.dev", devPort: "1337"))
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let web = WKWebView(frame: .zero, configuration: config)
        _ = VaultQRScanner(webView: web, environment: environment)
        let url = try #require(URL(string: "http://\(host):1337/app/vault"))
        web.loadHTMLString(
            """
            <!doctype html><form class="vault-item-form"><div class="vault-item-editor">
            <input data-orumai-totp-seed><button type="button" data-orumai-scan-totp>Scan QR code</button>
            </div></form>
            """, baseURL: url)
        let deadline = ContinuousClock.now + .seconds(10)
        while (web.isLoading || web.url == nil) && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        try #require(web.url == url)
        return web
    }

    @Test func isolatedHandlerOnlyAdvertisesOnConfiguredOrigin() async throws {
        for host in ["localhost", "other.test"] {
            let web = try await editor(host: host)
            let advertised =
                try await web.evaluateJavaScript(
                    "document.documentElement.hasAttribute('data-orumai-totp-scanner')") as? Bool
            #expect(advertised == (host == "localhost"))
            let pageAPI =
                try await web.evaluateJavaScript(
                    "!!window.webkit?.messageHandlers?.scanTOTP") as? Bool
            #expect(pageAPI == false)
            let installed =
                try await web.evaluateJavaScript(
                    "!!window.webkit?.messageHandlers?.scanTOTP", in: nil, contentWorld: VaultQRScanner.world)
                as? Bool
            #expect(installed == true)
            let synthetic =
                try await web.evaluateJavaScript(
                    "const b = document.querySelector('button'); b.click(); b.hasAttribute('aria-busy')")
                as? Bool
            #expect(synthetic == false)
        }
    }

    @Test func deliversOnlyToTheUnchangedEditor() async throws {
        let web = try await editor()
        for mode in ["add", "replace", "cancel", "edit", "close", "submit", "pagehide"] {
            let result = try await web.callAsyncJavaScript(
                """
                const scan = \(VaultQRScanner.scanButton);
                const form = document.querySelector('form');
                const input = form.querySelector('input');
                const button = form.querySelector('button');
                input.type = 'text';
                input.value = mode === 'add' ? '' : 'original';
                const events = [];
                form.oninput = () => events.push('input');
                input.addEventListener('orumai-totp-scanned', () => events.push('scanned'), {once:true});
                const response = {postMessage: async request => {
                  if (request === 'cancel') return;
                  if (request !== (mode === 'add' ? 'add' : 'replace')) throw Error('bad request');
                  if (mode === 'edit') {
                    input.value = 'changed';
                    input.dispatchEvent(new Event('input'));
                  }
                  if (mode === 'close') form.remove();
                  if (mode === 'submit') input.disabled = true;
                  if (mode === 'pagehide') window.dispatchEvent(new Event('pagehide'));
                  return mode === 'cancel' ? null : 'fixture-result';
                }};
                await scan(button, response);
                if (!form.isConnected) document.body.append(form);
                input.disabled = false;
                if (button.hasAttribute('aria-busy') || button.textContent !== 'Scan QR code') return false;
                if (mode === 'add' || mode === 'replace')
                  return input.type === 'password' && input.value === 'fixture-result'
                    && events.join(',') === 'input,scanned';
                return input.value === (mode === 'edit' ? 'changed' : 'original') && !events.length;
                """,
                arguments: ["mode": mode], in: nil, contentWorld: VaultQRScanner.world)
            #expect(result as? Bool == true, "Scan completion for \(mode)")
        }
    }
}
#endif
