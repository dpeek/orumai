#if os(iOS)
import AVFoundation
import OrumaiCore
import UIKit
import VisionKit

/// One native camera request. Only an explicitly confirmed provisioning URI
/// returns to the editor. WebKit never receives camera frames or raw results.
@MainActor
final class MobileQRScan: NSObject, DataScannerViewControllerDelegate {
    private let navigation = UINavigationController()
    private var scanner: DataScannerViewController?
    private var answer: CheckedContinuation<TOTPQRCode?, Never>?
    private var replacing = false

    func run(in presenter: UIViewController, replacing: Bool) async -> TOTPQRCode? {
        guard let scene = presenter.viewIfLoaded?.window?.windowScene,
            scene.activationState == .foregroundActive, !Task.isCancelled
        else { return nil }

        if DataScannerViewController.isSupported,
            AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined
        {
            _ = await AVCaptureDevice.requestAccess(for: .video)
            // The system prompt can resign the scene briefly. A true background
            // transition cancels this request and locks the editor in MobileBrowser.
            let deadline = ContinuousClock.now + .seconds(3)
            while !Task.isCancelled && scene.activationState == .foregroundInactive && .now < deadline {
                try? await Task.sleep(for: .milliseconds(50))
            }
        }
        guard !Task.isCancelled, scene.activationState == .foregroundActive,
            presenter.viewIfLoaded?.window?.windowScene === scene, presenter.presentedViewController == nil
        else { return nil }

        self.replacing = replacing
        navigation.modalPresentationStyle = .overFullScreen
        navigation.view.backgroundColor = .systemBackground
        // The camera delegate and the controls refer to this single-use session weakly.
        defer { withExtendedLifetime(self) {} }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard !Task.isCancelled else { return continuation.resume(returning: nil) }
                answer = continuation
                prepareCamera()
                presenter.present(navigation, animated: false) { [weak self] in self?.start() }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.finish(nil) }
        }
    }

    private func show(_ controller: UIViewController) {
        controller.navigationItem.leftBarButtonItem = UIBarButtonItem(
            systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.finish(nil) })
        navigation.setViewControllers([controller], animated: false)
    }

    private func prepareCamera() {
        guard answer != nil else { return }
        guard DataScannerViewController.isSupported, DataScannerViewController.isAvailable,
            AVCaptureDevice.authorizationStatus(for: .video) == .authorized
        else {
            unavailable()
            return
        }
        let camera = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .balanced,
            recognizesMultipleItems: true, isHighFrameRateTrackingEnabled: false,
            isGuidanceEnabled: false, isHighlightingEnabled: true)
        camera.delegate = self
        camera.title = "Scan QR code"
        camera.navigationItem.prompt = Self.instruction
        scanner = camera
        show(camera)
    }

    private func start() {
        guard let scanner, answer != nil else { return }
        do { try scanner.startScanning() } catch { unavailable() }
    }

    private func stop() {
        scanner?.delegate = nil
        scanner?.stopScanning()
        scanner = nil
    }

    private func finish(_ code: TOTPQRCode?) {
        guard let answer else { return }
        self.answer = nil
        stop()
        navigation.dismiss(animated: false)
        answer.resume(returning: code)
    }

    private func unavailable() {
        guard answer != nil else { return }
        stop()
        let denied = AVCaptureDevice.authorizationStatus(for: .video) == .denied
        let message = UIViewController()
        var state = UIContentUnavailableConfiguration.empty()
        state.image = UIImage(systemName: "camera.fill")
        state.text = denied ? "Camera access is off" : "Camera scanning unavailable"
        state.secondaryText =
            denied
            ? "Allow camera access in Settings → Apps → Orumai, or enter the setup key manually."
            : "You can enter the setup key in the TOTP seed field instead."
        state.button.title = "Return to Login"
        state.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.finish(nil) }
        message.contentUnavailableConfiguration = state
        show(message)
    }

    private func review(_ code: TOTPQRCode) {
        // Remove the live camera view before showing the account for approval.
        stop()
        let review = UIViewController()
        review.title = replacing ? "Replace TOTP seed?" : "Use this code?"
        var state = UIContentUnavailableConfiguration.empty()
        state.image = UIImage(systemName: "checkmark.shield")
        state.text = code.label
        state.secondaryText =
            replacing
            ? "This replaces the existing setup key when you save this login."
            : "Check the account before adding its setup key to this login."
        state.button.title = replacing ? "Replace Seed" : "Use Code"
        state.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.finish(code) }
        state.secondaryButton.title = "Scan Again"
        state.secondaryButtonProperties.primaryAction = UIAction { [weak self] _ in
            self?.prepareCamera()
            self?.start()
        }
        review.contentUnavailableConfiguration = state
        show(review)
    }

    private static let instruction = "Point at an authenticator QR code."

    enum Match: Equatable {
        case none, unsupported, multiple
        case single(TOTPQRCode)

        init(_ payloads: [String]) {
            let codes = payloads.compactMap(TOTPQRCode.init)
            guard let first = codes.first else {
                self = payloads.isEmpty ? .none : .unsupported
                return
            }
            self =
                codes.dropFirst().contains(where: { !$0.uri.utf8.elementsEqual(first.uri.utf8) })
                ? .multiple : .single(first)
        }
    }

    private func recognize(_ camera: DataScannerViewController, _ items: [RecognizedItem]) {
        guard camera === scanner else { return }
        let payloads = items.compactMap { item -> String? in
            guard case .barcode(let barcode) = item else { return nil }
            return barcode.payloadStringValue
        }
        let prompt: String
        switch Match(payloads) {
        case .none: prompt = Self.instruction
        case .unsupported: prompt = "Scan an authenticator setup code."
        case .multiple: prompt = "Tap the QR code you want to use."
        case .single(let code): return review(code)
        }
        if camera.navigationItem.prompt != prompt { camera.navigationItem.prompt = prompt }
    }

    func dataScanner(
        _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
        allItems: [RecognizedItem]
    ) {
        recognize(dataScanner, allItems)
    }

    func dataScanner(_ dataScanner: DataScannerViewController, didTapOn item: RecognizedItem) {
        recognize(dataScanner, [item])
    }

    func dataScanner(
        _ dataScanner: DataScannerViewController, didUpdate updatedItems: [RecognizedItem],
        allItems: [RecognizedItem]
    ) {
        recognize(dataScanner, allItems)
    }

    func dataScanner(
        _ dataScanner: DataScannerViewController, didRemove removedItems: [RecognizedItem],
        allItems: [RecognizedItem]
    ) {
        recognize(dataScanner, allItems)
    }

    func dataScanner(
        _ dataScanner: DataScannerViewController,
        becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
    ) {
        if dataScanner === scanner { unavailable() }
    }
}
#endif
