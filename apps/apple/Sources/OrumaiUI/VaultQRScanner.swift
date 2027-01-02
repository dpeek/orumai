import OrumaiCore
import WebKit

#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Only the isolated main-frame click handler can request a scan. Page scripts
/// have no capture API. A result belongs to one field in one live editor.
@MainActor
public final class VaultQRScanner: NSObject, WKScriptMessageHandlerWithReply {
    static let world = WKContentWorld.world(name: "Orumai QR scanner")
    private let environment: AppleEnvironment
    private weak var webView: WKWebView?
    private var request: Task<TOTPQRCode?, Never>?

    private let scan: @MainActor (_ replacing: Bool) async -> TOTPQRCode?

    #if os(macOS)
    public convenience init(webView: WKWebView, environment: AppleEnvironment) {
        self.init(webView: webView, environment: environment) { [weak webView] replacing in
            guard let window = webView?.window, window.isKeyWindow, window.attachedSheet == nil else {
                return nil
            }
            return await MacQRScan().run(in: window, replacing: replacing)
        }
    }
    #else
    public convenience init(webView: WKWebView, environment: AppleEnvironment, presenter: UIViewController) {
        self.init(webView: webView, environment: environment) { [weak presenter] replacing in
            guard let presenter, presenter.presentedViewController == nil else { return nil }
            return await MobileQRScan().run(in: presenter, replacing: replacing)
        }
    }
    #endif

    init(
        webView: WKWebView, environment: AppleEnvironment,
        scan: @escaping @MainActor (Bool) async -> TOTPQRCode?
    ) {
        self.scan = scan
        self.environment = environment
        self.webView = webView
        super.init()
        let controller = webView.configuration.userContentController
        controller.addScriptMessageHandler(self, contentWorld: Self.world, name: "scanTOTP")
        controller.addUserScript(
            WKUserScript(
                source: Self.script(origin: environment.origin), injectionTime: .atDocumentStart,
                forMainFrameOnly: true, in: Self.world))
    }

    public func cancel() {
        request?.cancel()
    }

    private func isVault(_ web: WKWebView) -> Bool {
        guard let url = web.url, environment.contains(url), url.path == "/app/vault",
            let window = web.window, !web.isHidden, !web.isLoading
        else { return false }
        #if os(macOS)
        return window.isVisible && NSApp.isActive
        #else
        return !window.isHidden && window.windowScene?.activationState == .foregroundActive
        #endif
    }

    public func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
    ) async -> (Any?, String?) {
        guard let web = webView, web === message.webView, message.frameInfo.isMainFrame,
            let source = message.frameInfo.request.url, environment.contains(source),
            let command = message.body as? String
        else { return (nil, nil) }

        if command == "cancel" {
            cancel()
            return (nil, nil)
        }
        guard request == nil, command == "add" || command == "replace", isVault(web),
            web.window?.isKeyWindow == true
        else { return (nil, nil) }

        let task = Task { [scan] in
            guard !Task.isCancelled else { return nil as TOTPQRCode? }
            return await scan(command == "replace")
        }
        request = task
        defer { request = nil }
        guard let code = await task.value, !task.isCancelled, isVault(web) else { return (nil, nil) }
        return (code.uri, nil)
    }

    // The origin is a compiled-in constant or localhost with a validated numeric port.
    static func script(origin: URL) -> String {
        """
        (() => {
          if (location.origin !== "\(origin.absoluteString)") return;
          document.documentElement.setAttribute("data-orumai-totp-scanner", "");
          const onVault = () => location.pathname === "/app/vault";
          const scan = \(scanButton);
          let busy = false;
          document.addEventListener("click", async event => {
            if (!event.isTrusted || busy || !onVault() || document.hidden) return;
            const button = event.target.closest("button[data-orumai-scan-totp]");
            if (!button) return;
            busy = true;
            try {
              await scan(button, window.webkit.messageHandlers.scanTOTP);
            } finally {
              busy = false;
            }
          }, true);
        })();
        """
    }

    static let scanButton = """
        async (button, scanner) => {
          const editor = button?.closest("form.vault-item-form .vault-item-editor");
          const seed = editor?.querySelector("input[data-orumai-totp-seed]");
          if (!seed || seed.disabled || seed.readOnly || button.disabled) return;
          const label = button.textContent;
          button.textContent = "Scanning…";
          button.setAttribute("aria-busy", "true");
          const prior = seed.value;
          const current = () => location.pathname === "/app/vault" && button.isConnected && seed.isConnected &&
              editor.contains(seed) && editor.contains(button) && !seed.disabled &&
              !seed.readOnly && !button.disabled && seed.value === prior;
          let cancelled = false;
          const cancel = () => {
            if (!cancelled) scanner.postMessage("cancel").catch(() => {});
            cancelled = true;
          };
          const observer = new MutationObserver(() => { if (!current()) cancel(); });
          observer.observe(document, {childList: true, subtree: true, attributes: true,
            attributeFilter: ["disabled", "readonly"]});
          seed.addEventListener("input", cancel);
          window.addEventListener("pagehide", cancel);
          let uri;
          try {
            uri = await scanner.postMessage(prior ? "replace" : "add");
          } catch {
            return;
          } finally {
            observer.disconnect();
            seed.removeEventListener("input", cancel);
            window.removeEventListener("pagehide", cancel);
            button.removeAttribute("aria-busy");
            button.textContent = label;
          }
          if (!uri || cancelled || !current()) return;
          seed.type = "password";
          seed.value = uri;
          seed.dispatchEvent(new Event("input", {bubbles: true}));
          seed.dispatchEvent(new Event("orumai-totp-scanned"));
        }
        """
}
