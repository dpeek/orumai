import AppKit
import OrumaiCore
import OrumaiUI
import SwiftUI
import WebKit

@MainActor
final class Orumai: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate,
    WKHTTPCookieStoreObserver,
    WKDownloadDelegate, NSWindowDelegate
{
    private let environment: AppleEnvironment
    private var home: URL { environment.home }
    private let webView: WKWebView
    private let qrScanner: VaultQRScanner
    private var window: NSWindow!
    private let settings: AutoFillSettings
    private var settingsWindow: NSWindow?
    private var hasLoadedPage = false
    private var downloadDestinations: [WKDownload: URL] = [:]

    init(environment: AppleEnvironment) {
        self.environment = environment
        let configuration = WKWebViewConfiguration()
        configuration.applicationNameForUserAgent =
            environment.isDevelopment ? "OrumaiMac/1 OrumaiDev/1" : "OrumaiMac/1"
        if environment.isDevelopment {
            // The bundle ID separates the web and native caches from the daily
            // app. Keep local browser profiles separate by port, too, since
            // cookies on localhost would otherwise span development servers.
            let key = "DevWebStore." + environment.origin.absoluteString
            let defaults = UserDefaults.standard
            let id = defaults.string(forKey: key).flatMap(UUID.init(uuidString:)) ?? UUID()
            defaults.set(id.uuidString, forKey: key)
            configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        }
        let cookies = configuration.websiteDataStore.httpCookieStore
        settings = AutoFillSettings(browserCredential: {
            BrowserCredential.select(await cookies.allCookies(), origin: environment.origin)
        })
        webView = WKWebView(frame: .zero, configuration: configuration)
        qrScanner = VaultQRScanner(webView: webView, environment: environment)
        super.init()
        cookies.add(self)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1120, height: 780),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = environment.title
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.contentView = webView
        let frameAutosaveName = environment.title + " Main Window"
        window.setFrameAutosaveName(frameAutosaveName)
        if !window.setFrameUsingName(frameAutosaveName) {
            window.center()
        }

        configureMenus()
        refreshAccount()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
        webView.load(URLRequest(url: home))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        refreshAccount()
    }

    private func refreshAccount() {
        Task { await settings.refreshAccount(showSettings: settingsWindow != nil) }
    }

    private func showMainWindow() {
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(webView)
    }

    @objc private func showVault() {
        showMainWindow()
        guard let url = webView.url, isOrumai(url), url.path != "/app/vault" else { return }
        // Activate the same route as the sidebar. A new document would drop
        // the in-memory unlock and bypass the web editor’s navigation checks.
        Task {
            _ = try? await webView.callAsyncJavaScript(
                """
                if (location.origin !== origin || location.pathname === "/app/vault") return;
                const link = document.querySelector('nav.app-nav a[href="/app/vault"]');
                if (link?.origin === origin) link.click();
                """,
                arguments: ["origin": environment.origin.absoluteString],
                in: nil, contentWorld: .defaultClient)
        }
    }

    @objc private func showSettings() {
        if let settingsWindow {
            settingsWindow.makeKeyAndOrderFront(nil)
            refreshAccount()
            return
        }
        let view = MacAutoFillSettingsView(settings: settings) { [weak self] in
            self?.settingsWindow?.close()
            self?.showMainWindow()
        }
        let panel = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 490, height: 440),
            styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        panel.title = environment.title + " Settings"
        panel.isReleasedWhenClosed = false
        panel.delegate = self
        panel.contentView = NSHostingView(rootView: view)
        panel.contentMinSize = NSSize(width: 410, height: 340)
        panel.center()
        settingsWindow = panel
        panel.makeKeyAndOrderFront(nil)
        refreshAccount()
    }

    func windowWillClose(_ notification: Notification) {
        if let closing = notification.object as? NSWindow, closing === window {
            qrScanner.cancel()
            return
        }
        guard let panel = notification.object as? NSWindow, panel === settingsWindow else { return }
        settings.cancelOperation()
        panel.contentView = nil
        settingsWindow = nil
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        refreshAccount()
    }

    private func configureMenus() {
        let mainMenu = NSMenu()

        let appMenu = NSMenu(title: environment.title)
        appMenu.addItem(
            withTitle: "Settings…", action: #selector(showSettings), keyEquivalent: ","
        ).target = self
        appMenu.addItem(.separator())
        appMenu.addItem(
            withTitle: "Quit " + environment.title, action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q")
        mainMenu.addItem(withTitle: environment.title, action: nil, keyEquivalent: "").submenu = appMenu

        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(
            withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        mainMenu.addItem(withTitle: "File", action: nil, keyEquivalent: "").submenu = fileMenu

        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: NSSelectorFromString("undo:"), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: NSSelectorFromString("redo:"), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        mainMenu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "").submenu = editMenu

        let vaultMenu = NSMenu(title: "Vault")
        let open = vaultMenu.addItem(
            withTitle: "Open Vault", action: #selector(showVault), keyEquivalent: "v")
        open.keyEquivalentModifierMask = [.command, .option]
        open.target = self
        vaultMenu.addItem(
            withTitle: "AutoFill Settings…", action: #selector(showSettings), keyEquivalent: ""
        ).target = self
        mainMenu.addItem(withTitle: "Vault", action: nil, keyEquivalent: "").submenu = vaultMenu

        let viewMenu = NSMenu(title: "View")
        let reloadItem = viewMenu.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        reloadItem.target = self
        mainMenu.addItem(withTitle: "View", action: nil, keyEquivalent: "").submenu = viewMenu
        NSApp.mainMenu = mainMenu
    }

    @objc private func reload() {
        if hasLoadedPage {
            webView.reload()
        } else {
            webView.load(URLRequest(url: home))
        }
    }

    private func isOrumai(_ url: URL) -> Bool {
        environment.contains(url)
    }

    private func openExternalLink(_ url: URL, from action: WKNavigationAction) {
        guard
            action.navigationType == .linkActivated
                || (!environment.isDevelopment && action.navigationType == .other),
            action.sourceFrame.isMainFrame,
            let source = action.sourceFrame.request.url, isOrumai(source),
            url.scheme == "https" || url.scheme == "http" || url.scheme == "mailto"
        else { return }

        NSWorkspace.shared.open(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
        -> WKNavigationActionPolicy
    {
        guard let url = action.request.url else { return .cancel }
        if isOrumai(url), url.path == "/app/settings/mac-autofill" {
            if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
                action.targetFrame?.isMainFrame == true, let source = action.sourceFrame.request.url,
                isOrumai(source), url.query == nil, url.fragment == nil
            {
                showSettings()
            }
            return .cancel
        }
        let isOrumaiBlob = url.scheme == "blob" && action.sourceFrame.request.url.map(isOrumai) == true
        if isOrumai(url) || (isOrumaiBlob && action.shouldPerformDownload) {
            return action.shouldPerformDownload ? .download : .allow
        }
        if action.targetFrame?.isMainFrame == false { return environment.isDevelopment ? .cancel : .allow }
        openExternalLink(url, from: action)
        return .cancel
    }

    func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for action: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        if isOrumai(url) {
            webView.load(action.request)
        } else {
            openExternalLink(url, from: action)
        }
        return nil
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        qrScanner.cancel()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        qrScanner.cancel()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hasLoadedPage = true
        refreshAccount()
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
    ) {
        guard !hasLoadedPage || environment.isDevelopment, (error as NSError).code != NSURLErrorCancelled,
            window.attachedSheet == nil
        else { return }
        let alert = NSAlert()
        alert.messageText = "Couldn’t open " + environment.title
        alert.informativeText = environment.localServerHint ?? error.localizedDescription
        alert.addButton(withTitle: "Retry")
        alert.addButton(withTitle: "Close")
        alert.beginSheetModal(for: window) { response in
            if response == .alertFirstButtonReturn {
                self.reload()
            } else {
                self.window.close()
            }
        }
    }

    func webView(
        _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo
    ) async -> Bool {
        guard frame.isMainFrame, let url = frame.request.url, isOrumai(url),
            window.attachedSheet == nil
        else { return false }
        let alert = NSAlert()
        alert.messageText = environment.title
        alert.informativeText = message
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Continue")
        return await alert.beginSheetModal(for: window) == .alertSecondButtonReturn
    }

    func webView(
        _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo
    ) async -> [URL]? {
        guard let source = frame.request.url, isOrumai(source) else { return nil }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = !parameters.allowsDirectories
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String
    )
        async -> URL?
    {
        guard let directory = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        else {
            return nil
        }
        let name = (suggestedFilename as NSString).lastPathComponent
        guard !name.isEmpty, name != ".", name != "..", name != "/" else { return nil }

        let file = name as NSString
        let stem = file.deletingPathExtension
        let suffix = file.pathExtension.isEmpty ? "" : ".\(file.pathExtension)"
        var destination = directory.appendingPathComponent(name)
        var copy = 2
        while FileManager.default.fileExists(atPath: destination.path)
            || downloadDestinations.values.contains(destination)
        {
            destination = directory.appendingPathComponent("\(stem) \(copy)\(suffix)")
            copy += 1
        }
        downloadDestinations[download] = destination
        return destination
    }

    func downloadDidFinish(_ download: WKDownload) {
        downloadDestinations.removeValue(forKey: download)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadDestinations.removeValue(forKey: download)
        window.presentError(error, modalFor: window, delegate: nil, didPresent: nil, contextInfo: nil)
    }
}

guard let environment = AppleEnvironment.current else {
    print("Launch Orumai from the Orumai or Orumai Dev application bundle.")
    exit(EXIT_FAILURE)
}
let application = NSApplication.shared
let delegate = Orumai(environment: environment)
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
