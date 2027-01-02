import OrumaiCore
import OrumaiUI
import SwiftUI
import WebKit

/// The workspace and the vault share this web view and WebKit's persistent cookie store.
final class MobileBrowser: UIViewController, WKNavigationDelegate, WKUIDelegate, WKHTTPCookieStoreObserver {
    private let environment: AppleEnvironment
    private let settings: AutoFillSettings
    private let cookies: WKHTTPCookieStore
    private let configuration: WKWebViewConfiguration
    private var web: WKWebView!
    private var qrScanner: VaultQRScanner?
    private weak var settingsSheet: UIViewController?
    private var accountWatch: Task<Void, Never>?
    private var generation = 0
    private var locked: Bool? = true
    private var confirmation: CheckedContinuation<Bool, Never>?
    private let downloads = MobileDownloads()
    private let loading = UIActivityIndicatorView(style: .medium)

    init(
        environment: AppleEnvironment, dataStore: WKWebsiteDataStore = .default(),
        settings injected: AutoFillSettings? = nil
    ) {
        self.environment = environment
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = dataStore
        configuration.applicationNameForUserAgent = "OrumaiMobile/1"
        self.configuration = configuration
        let cookies = configuration.websiteDataStore.httpCookieStore
        self.cookies = cookies
        settings =
            injected
            ?? AutoFillSettings(browserCredential: {
                BrowserCredential.select(await cookies.allCookies(), origin: environment.origin)
            })
        super.init(nibName: nil, bundle: nil)
        cookies.add(self)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        loading.center = view.center
        loading.autoresizingMask = [
            .flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin,
        ]
        view.addSubview(loading)
        prepareBrowser()
    }

    private func prepareBrowser() {
        qrScanner?.cancel()
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.removeFromSuperview()
        // A replacement after a failed lock must not share the old document's handlers.
        configuration.userContentController = WKUserContentController()
        web = WKWebView(frame: view.bounds, configuration: configuration)
        qrScanner = VaultQRScanner(webView: web, environment: environment, presenter: self)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self
        web.uiDelegate = self
        view.insertSubview(web, at: 0)
        contentUnavailableConfiguration = nil
    }

    func openWorkspace() {
        loadViewIfNeeded()
        refreshAccount()
        loading.startAnimating()
        web.load(URLRequest(url: environment.home.appending(path: "vault")))
    }

    private func reload() {
        prepareBrowser()
        openWorkspace()
    }

    private func failedToLoad() {
        loading.stopAnimating()
        web.isHidden = true
        var state = UIContentUnavailableConfiguration.empty()
        state.image = UIImage(systemName: "wifi.exclamationmark")
        state.text = "Couldn’t open Orumai"
        state.secondaryText = "Check your connection and try again."
        state.button.title = "Try Again"
        state.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.reload() }
        contentUnavailableConfiguration = state
    }

    func showSettings() {
        guard presentedViewController == nil else { return }
        let sheet = UIHostingController(rootView: MobileAutoFillSettingsView(settings: settings))
        settingsSheet = sheet
        present(sheet, animated: true)
    }

    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        refreshAccount()
    }

    private func refreshAccount() {
        Task { await settings.refreshAccount(showSettings: settingsSheet != nil) }
    }

    func disconnect() {
        lockForBackground()
        cookies.remove(self)
        web.navigationDelegate = nil
        web.uiDelegate = nil
    }

    func pause() {
        accountWatch?.cancel()
        accountWatch = nil
    }

    private func answerConfirmation(_ result: Bool) {
        let pending = confirmation
        confirmation = nil
        pending?.resume(returning: result)
    }

    func lockForBackground() {
        pause()
        qrScanner?.cancel()
        settings.cancelOperation()
        downloads.cancel()
        if confirmation != nil {
            presentedViewController?.dismiss(animated: false)
            answerConfirmation(false)
        }
        generation += 1
        let cycle = generation
        guard let url = web.url, environment.contains(url) else {
            locked = false
            return
        }
        locked = nil
        // The existing pagehide handlers forget the remembered vault key on
        // every route, cancel pending work and clear any open vault editor.
        // Use the original WebKit entry point for iOS 18 compatibility.
        web.evaluateJavaScript(
            """
            (() => {
                if (location.origin !== "\(environment.origin.absoluteString)") return false;
                window.dispatchEvent(new Event("pagehide"));
                document.querySelector("form#vault-setup")?.reset();
                const reader = document.querySelector("orumai-vault-reader");
                return !reader || !!reader.querySelector(".vault-workspace[data-locked] form.vault-access-content");
            })()
            """
        ) { [weak self] result, _ in
            guard let self, cycle == generation else { return }
            locked = result as? Bool == true
        }
    }

    func resume() async -> Bool {
        // WebKit can suspend in the background. Keep the shield up until
        // cleanup completes, replacing an unresponsive view after two seconds.
        let cycle = generation
        let deadline = ContinuousClock.now + .seconds(2)
        while cycle == generation && locked == nil && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(20))
        }
        guard cycle == generation else { return false }
        if locked != true {
            generation += 1
            locked = true
            reload()
        }
        downloads.removeLeftovers()
        if settingsSheet == nil { refreshAccount() }
        pause()
        accountWatch = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard let self else { return }
                await settings.checkForSignOut(showSettings: settingsSheet != nil)
            }
        }
        return true
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
        -> WKNavigationActionPolicy
    {
        guard let url = action.request.url else { return .cancel }
        let trusted =
            action.sourceFrame.isMainFrame && action.sourceFrame.request.url.map(environment.contains) == true
        if environment.contains(url), url.path == "/app/settings/ios-autofill" {
            let mailLink =
                action.sourceFrame.request.url?.absoluteString == "about:srcdoc" && action.targetFrame == nil
            if trusted || mailLink, action.navigationType == .linkActivated,
                action.targetFrame?.isMainFrame == true, url.query == nil, url.fragment == nil
            {
                showSettings()
            }
            return .cancel
        }
        if action.shouldPerformDownload {
            return trusted && MobileDownloads.accepts(url, environment: environment) ? .download : .cancel
        }
        if environment.contains(url) { return .allow }
        // Mail HTML is rendered in a sandboxed srcdoc frame.
        if action.targetFrame?.isMainFrame == false, url.absoluteString == "about:srcdoc" { return .allow }
        let mailLink =
            action.sourceFrame.request.url?.absoluteString == "about:srcdoc" && action.targetFrame == nil
        if trusted || mailLink, action.navigationType == .linkActivated,
            action.targetFrame?.isMainFrame != false,
            ["https", "http", "mailto", "tel"].contains(url.scheme),
            url.user == nil, url.password == nil
        {
            await UIApplication.shared.open(url)
        }
        return .cancel
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = action.request.url, environment.contains(url),
            action.sourceFrame.isMainFrame, action.sourceFrame.request.url.map(environment.contains) == true
        {
            webView.load(action.request)
        }
        return nil
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloads.begin(download, presenting: self, environment: environment)
    }

    func webView(
        _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
        initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType
    ) async -> WKPermissionDecision {
        // Camera permission belongs to the native scanner, never the workspace or mail frames.
        .deny
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        guard frame.isMainFrame, let url = frame.request.url, environment.contains(url),
            presentedViewController == nil, view.window?.windowScene?.activationState == .foregroundActive
        else { return false }
        return await withCheckedContinuation { answer in
            confirmation = answer
            let alert = UIAlertController(title: "Orumai", message: message, preferredStyle: .alert)
            alert.addAction(
                UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
                    self?.answerConfirmation(false)
                })
            alert.addAction(
                UIAlertAction(title: "Continue", style: .default) { [weak self] _ in
                    self?.answerConfirmation(true)
                })
            present(alert, animated: true)
        }
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if webView === web { qrScanner?.cancel() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === web else { return }
        loading.stopAnimating()
        refreshAccount()
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
    ) {
        guard webView === web, (error as NSError).code != NSURLErrorCancelled else { return }
        if loading.isAnimating { failedToLoad() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if webView === web, (error as NSError).code != NSURLErrorCancelled { failedToLoad() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === web else { return }
        qrScanner?.cancel()
        failedToLoad()
    }
}
