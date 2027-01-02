import OrumaiCore
import UIKit
import WebKit

/// Attachments and vault exports use browser-generated blobs. Let the user
/// choose the destination and retain no export in the app after the picker.
@MainActor
final class MobileDownloads: NSObject, WKDownloadDelegate, UIDocumentPickerDelegate,
    UIAdaptivePresentationControllerDelegate
{
    private weak var presenter: UIViewController?
    private weak var activePicker: UIDocumentPickerViewController?
    private var current: WKDownload?
    private var file: URL?
    private let folder = URL.temporaryDirectory.appending(path: "OrumaiExports", directoryHint: .isDirectory)

    override init() {
        super.init()
        // A previous process may have terminated during a save.
        cleanup()
    }

    static func accepts(_ url: URL, environment: AppleEnvironment) -> Bool {
        if environment.contains(url) {
            let parts = url.pathComponents
            return url.path == "/api/calendar/export"
                || (parts.count == 5 && parts[1] == "api" && parts[2] == "files" && parts[4] == "download")
        }
        guard url.scheme == "blob", let source = URL(string: String(url.absoluteString.dropFirst(5))) else {
            return false
        }
        return environment.contains(source)
    }

    func begin(_ download: WKDownload, presenting: UIViewController, environment: AppleEnvironment) {
        guard current == nil, let url = download.originalRequest?.url,
            Self.accepts(url, environment: environment)
        else {
            download.cancel { _ in }
            return
        }
        current = download
        presenter = presenting
        download.delegate = self
    }

    func download(
        _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String
    ) async -> URL? {
        guard download === current else { return nil }
        do {
            try FileManager.default.createDirectory(
                at: folder, withIntermediateDirectories: false,
                attributes: [.protectionKey: FileProtectionType.complete])
            let name = (suggestedFilename as NSString).lastPathComponent
            let target = folder.appendingPathComponent(name, isDirectory: false)
            guard !name.isEmpty, name != ".", name != "..", name != "/",
                target.standardizedFileURL.deletingLastPathComponent() == folder.standardizedFileURL
            else { throw CocoaError(.fileWriteInvalidFileName) }
            file = target
            return target
        } catch {
            failed()
            return nil
        }
    }

    func download(
        _ download: WKDownload, decidedPolicyForHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> WKDownload.RedirectPolicy {
        .cancel
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard download === current else { return }
        guard let file, let presenter, presenter.presentedViewController == nil,
            presenter.view.window?.windowScene?.activationState == .foregroundActive
        else { return cleanup() }
        do {
            try FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.complete], ofItemAtPath: file.path)
        } catch { return failed() }
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        activePicker = picker
        picker.delegate = self
        picker.presentationController?.delegate = self
        presenter.present(picker, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if download === current { failed() }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if controller === activePicker { cleanup() }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if controller === activePicker { cleanup() }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        if presentationController.presentedViewController === activePicker { cleanup() }
    }

    func cancel() {
        activePicker?.dismiss(animated: false)
        if activePicker == nil { current?.cancel { _ in } }
        cleanup()
    }

    func removeLeftovers() {
        if current == nil { try? FileManager.default.removeItem(at: folder) }
    }

    private func cleanup() {
        current = nil
        activePicker = nil
        file = nil
        removeLeftovers()
    }

    private func failed() {
        cleanup()
        guard let presenter, presenter.presentedViewController == nil else { return }
        let alert = UIAlertController(
            title: "Couldn’t save the file", message: "Try downloading it again.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        presenter.present(alert, animated: true)
    }
}
