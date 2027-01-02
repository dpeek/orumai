#if os(macOS)
import AppKit

@MainActor
final class MacQRSelection: NSObject {
    private var panels = [SelectionPanel]()
    private var timeout: Task<Void, Never>?
    private var pending: (id: UUID, result: CheckedContinuation<CGImage?, Never>)?

    func select(from captures: [(screen: NSScreen, image: CGImage)]) async -> CGImage? {
        guard pending == nil, !captures.isEmpty, !Task.isCancelled, NSApp.isActive else { return nil }
        let id = UUID()
        let crop: CGImage? = await withTaskCancellationHandler {
            await withCheckedContinuation { result in
                guard !Task.isCancelled else { return result.resume(returning: nil) }
                pending = (id, result)
                let center = NotificationCenter.default
                for name in [
                    NSApplication.willResignActiveNotification,
                    NSApplication.didChangeScreenParametersNotification,
                    NSWindow.didBecomeKeyNotification,
                ] {
                    center.addObserver(self, selector: #selector(interrupted), name: name, object: nil)
                }
                NSWorkspace.shared.notificationCenter.addObserver(
                    self, selector: #selector(interrupted),
                    name: NSWorkspace.activeSpaceDidChangeNotification, object: nil)
                timeout = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(60))
                    if !Task.isCancelled { self?.cancel() }
                }
                panels = captures.map { screen, image in
                    let panel = SelectionPanel(
                        contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
                    panel.level = .popUpMenu
                    panel.collectionBehavior = [.fullScreenAuxiliary, .ignoresCycle]
                    panel.animationBehavior = .none
                    panel.hasShadow = false
                    panel.isReleasedWhenClosed = false
                    panel.isExcludedFromWindowsMenu = true
                    let overlay = SelectionView(size: screen.frame.size, image: image) { [weak self] crop in
                        guard let self, pending?.id == id else { return }
                        finish(crop)
                    }
                    panel.contentView = overlay
                    panel.makeFirstResponder(overlay)
                    return panel
                }
                for panel in panels { panel.orderFront(nil) }
                (panels.first { $0.frame.contains(NSEvent.mouseLocation) } ?? panels.first)?.makeKey()
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.pending?.id == id { self?.cancel() }
            }
        }
        return withExtendedLifetime(self) { Task.isCancelled ? nil : crop }
    }

    @objc private func interrupted(_ notification: Notification) {
        // A click on another display transfers focus to its own selection panel.
        if let window = notification.object as? NSWindow, panels.contains(where: { $0 === window }) { return }
        cancel()
    }

    func cancel() { finish(nil) }

    private func finish(_ image: CGImage?) {
        guard let pending else { return }
        self.pending = nil
        timeout?.cancel()
        timeout = nil
        NotificationCenter.default.removeObserver(self)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        for panel in panels {
            panel.contentView = nil
            panel.close()
        }
        panels.removeAll()
        pending.result.resume(returning: image)
    }

    // AppKit measures from the bottom left. CGImage crops from the top left.
    // Use the actual image dimensions even when the display uses scaled mode.
    nonisolated static func pixelRect(from start: CGPoint, to end: CGPoint, in bounds: CGRect, pixels: CGSize)
        -> CGRect?
    {
        let area = dragRect(from: start, to: end, in: bounds)
        guard !area.isEmpty, pixels.width > 0, pixels.height > 0 else { return nil }
        let x = pixels.width / bounds.width
        let y = pixels.height / bounds.height
        return CGRect(
            x: (area.minX - bounds.minX) * x, y: (bounds.maxY - area.maxY) * y,
            width: area.width * x, height: area.height * y
        ).integral.intersection(CGRect(origin: .zero, size: pixels))
    }

    fileprivate nonisolated static func dragRect(from start: CGPoint, to end: CGPoint, in bounds: CGRect)
        -> CGRect
    {
        CGRect(x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y)
            .standardized.intersection(bounds)
    }
}

private final class SelectionPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

private final class SelectionView: NSView {
    private let image: CGImage
    private let finish: (CGImage?) -> Void
    private let instruction = "Drag around a QR code. Press Esc to cancel."
    private var start: CGPoint?
    private var selection = CGRect.zero

    init(size: CGSize, image: CGImage, finish: @escaping (CGImage?) -> Void) {
        self.image = image
        self.finish = finish
        super.init(frame: CGRect(origin: .zero, size: size))
        setAccessibilityLabel(instruction)
        addTrackingArea(
            NSTrackingArea(
                rect: .zero, options: [.inVisibleRect, .activeInActiveApp, .cursorUpdate],
                owner: self, userInfo: nil))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func cursorUpdate(with event: NSEvent) { NSCursor.crosshair.set() }
    override func cancelOperation(_ sender: Any?) { finish(nil) }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { finish(nil) } else { super.keyDown(with: event) }
    }

    override func mouseDown(with event: NSEvent) {
        start = convert(event.locationInWindow, from: nil)
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start else { return }
        let previous = selection
        selection = MacQRSelection.dragRect(
            from: start, to: convert(event.locationInWindow, from: nil), in: bounds)
        setNeedsDisplay(previous.union(selection).insetBy(dx: -2, dy: -2))
    }

    override func mouseUp(with event: NSEvent) {
        guard let start else { return }
        self.start = nil
        selection = .zero
        needsDisplay = true
        guard
            let rect = MacQRSelection.pixelRect(
                from: start, to: convert(event.locationInWindow, from: nil), in: bounds,
                pixels: CGSize(width: image.width, height: image.height))
        else { return }
        finish(image.cropping(to: rect))
    }

    override func draw(_ dirtyRect: NSRect) {
        NSGraphicsContext.current?.cgContext.draw(image, in: bounds)
        let shade = NSBezierPath(rect: bounds)
        shade.windingRule = .evenOdd
        if !selection.isEmpty { shade.appendRect(selection) }
        NSColor.black.withAlphaComponent(0.42).setFill()
        shade.fill()
        if !selection.isEmpty {
            NSColor.white.setStroke()
            NSBezierPath(rect: selection).stroke()
        }
        guard start == nil else { return }
        let hint = NSAttributedString(
            string: instruction,
            attributes: [
                .font: NSFont.systemFont(ofSize: 14, weight: .medium), .foregroundColor: NSColor.white,
            ])
        let size = hint.size()
        let origin = CGPoint(x: bounds.midX - size.width / 2, y: bounds.maxY - 72 - size.height)
        let box = CGRect(origin: origin, size: size).insetBy(dx: -16, dy: -10)
        NSColor.black.withAlphaComponent(0.78).setFill()
        NSBezierPath(roundedRect: box, xRadius: 10, yRadius: 10).fill()
        hint.draw(at: origin)
    }
}
#endif
