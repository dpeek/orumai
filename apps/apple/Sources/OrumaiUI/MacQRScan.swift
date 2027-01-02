#if os(macOS)
import AppKit
import OrumaiCore
import ScreenCaptureKit

@MainActor
struct MacQRScan {
    typealias Capture = (screen: NSScreen, image: CGImage)

    func run(in window: NSWindow, replacing: Bool) async -> TOTPQRCode? {
        do {
            let codes = try await findCodes()
            try Task.checkCancellation()
            guard NSApp.isActive, window.isVisible, window.attachedSheet == nil else { return nil }
            window.makeKeyAndOrderFront(nil)
            guard !codes.isEmpty else {
                await explain(
                    "No authenticator QR code found", in: window,
                    "Make sure the entire QR code is visible. Try zooming in or entering the setup key manually."
                )
                return nil
            }
            // A different display may contain an unrelated code. Confirm even
            // a single match in native UI before releasing a seed to WebKit.
            return await choose(codes, replacing: replacing, in: window)
        } catch is CancellationError {
            return nil
        } catch {
            guard !Task.isCancelled, window.isVisible, window.attachedSheet == nil else { return nil }
            if (error as NSError).domain == SCStreamErrorDomain
                && (error as NSError).code == SCStreamError.userDeclined.rawValue
            {
                await explain(
                    "Allow screen capture to scan QR codes", in: window,
                    "In System Settings → Privacy & Security → Screen & System Audio Recording, allow \(window.title). Reopen the app if prompted. You can also enter the setup key manually."
                )
            } else {
                await explain(
                    "Couldn’t scan the screen", in: window,
                    "Try scanning again or enter the setup key manually.")
            }
            return nil
        }
    }

    // Release the display images before presenting any account chooser.
    private func findCodes() async throws -> [TOTPQRCode] {
        let captures = try await captureScreens()
        return try await Self.findCodes(in: captures.map(\.image)) {
            await MacQRSelection().select(from: captures)
        }
    }

    static func findCodes(in images: [CGImage], select: () async -> CGImage?) async throws -> [TOTPQRCode] {
        let codes = try await recognize(images)
        guard codes.isEmpty else { return codes }
        try Task.checkCancellation()
        guard let selected = await select() else { throw CancellationError() }
        return try await recognize([selected])
    }

    private nonisolated static func recognize(_ images: [CGImage]) async throws -> [TOTPQRCode] {
        var seen = Set<Data>()
        var codes: [TOTPQRCode] = []
        for image in images {
            try Task.checkCancellation()
            let detected = try autoreleasepool { try TOTPQRCode.detect(in: image) }
            for code in detected where seen.insert(Data(code.uri.utf8)).inserted {
                codes.append(code)
            }
        }
        return codes
    }

    private func captureScreens() async throws -> [Capture] {
        try Task.checkCancellation()
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        // Excluding Orumai reveals the page behind it without losing key focus
        // or capturing the vault. No stream, clipboard or screenshot files.
        let pid = ProcessInfo.processInfo.processIdentifier
        let own = content.applications.filter {
            $0.processID == pid || $0.bundleIdentifier == "com.dpeek.orumai"
                || $0.bundleIdentifier == "com.dpeek.orumai.dev"
        }
        guard own.contains(where: { $0.processID == pid }) else { throw CaptureError.unavailable }
        var captures: [Capture] = []
        for screen in NSScreen.screens {
            try Task.checkCancellation()
            guard NSApp.isActive else { throw CancellationError() }
            guard
                let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")]
                    as? CGDirectDisplayID,
                let display = content.displays.first(where: { $0.displayID == id })
            else { throw CaptureError.unavailable }
            let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
            let configuration = SCStreamConfiguration()
            configuration.width = Int((filter.contentRect.width * CGFloat(filter.pointPixelScale)).rounded())
            configuration.height = Int(
                (filter.contentRect.height * CGFloat(filter.pointPixelScale)).rounded())
            configuration.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(
                contentFilter: filter, configuration: configuration)
            captures.append((screen, image))
        }
        guard !captures.isEmpty else { throw CaptureError.unavailable }
        return captures
    }

    private enum CaptureError: Error { case unavailable }

    private func choose(_ codes: [TOTPQRCode], replacing: Bool, in window: NSWindow) async -> TOTPQRCode? {
        let alert = NSAlert()
        alert.messageText =
            replacing
            ? "Replace the existing TOTP seed?"
            : codes.count > 1 ? "Choose a verification code" : "Use this verification code?"
        let picker = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 290, height: 28))
        for (index, code) in codes.enumerated() {
            picker.addItem(withTitle: "\(index + 1). \(code.label)")
        }
        if codes.count > 1 {
            alert.accessoryView = picker
            picker.setAccessibilityLabel("Authenticator account")
        }
        let explanation =
            "Check the account before adding its setup key to this login. Save the login to keep it."
        alert.informativeText = codes.count == 1 ? "\(codes[0].label)\n\n\(explanation)" : explanation
        alert.addButton(withTitle: replacing ? "Replace Seed" : "Use Code")
        alert.addButton(withTitle: "Cancel")
        guard await present(alert, in: window) == .alertFirstButtonReturn,
            codes.indices.contains(picker.indexOfSelectedItem)
        else { return nil }
        return codes[picker.indexOfSelectedItem]
    }

    private func explain(_ title: String, in window: NSWindow, _ detail: String) async {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        alert.addButton(withTitle: "OK")
        _ = await present(alert, in: window)
    }

    private func present(_ alert: NSAlert, in window: NSWindow) async -> NSApplication.ModalResponse {
        await withTaskCancellationHandler {
            guard !Task.isCancelled else { return .cancel }
            return await alert.beginSheetModal(for: window)
        } onCancel: {
            Task { @MainActor in
                if alert.window.sheetParent === window { window.endSheet(alert.window, returnCode: .cancel) }
            }
        }
    }
}
#endif
