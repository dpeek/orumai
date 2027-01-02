#if !PROBE_ROUNDTRIP
import AuthenticationServices
import SwiftUI

// Only demonstrate routing. Never return a password, assertion or registration.
final class CredentialProviderViewController: ASCredentialProviderViewController {
    override func provideCredentialWithoutUserInteraction(for request: any ASCredentialRequest) {
        let match = request.type == .passkeyAssertion && TestIdentity.matches(request.credentialIdentity)
        cancel(match ? .userInteractionRequired : .credentialIdentityNotFound)
    }

    override func prepareInterfaceToProvideCredential(for request: any ASCredentialRequest) {
        guard request.type == .passkeyAssertion, TestIdentity.matches(request.credentialIdentity) else {
            return cancel(.credentialIdentityNotFound)
        }
        showIfPublished()
    }

    override func prepareCredentialList(
        for serviceIdentifiers: [ASCredentialServiceIdentifier],
        requestParameters: ASPasskeyCredentialRequestParameters
    ) {
        guard
            TestIdentity.accepts(
                domain: requestParameters.relyingPartyIdentifier,
                allowed: requestParameters.allowedCredentials
            )
        else {
            return cancel(.credentialIdentityNotFound)
        }
        showIfPublished()
    }

    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        cancel(.credentialIdentityNotFound)
    }

    override func prepareInterface(forPasskeyRegistration registrationRequest: any ASCredentialRequest) {
        cancel(.userCanceled)
    }

    private func cancel(_ code: ASExtensionError.Code) {
        extensionContext.cancelRequest(withError: ASExtensionError(code))
    }

    private func showIfPublished() {
        Task { @MainActor [self] in
            guard await ASCredentialIdentityStore.shared.state().isEnabled,
                await TestIdentity.publication() == .published
            else {
                return cancel(.credentialIdentityNotFound)
            }
            let content = VStack(spacing: 16) {
                Text("Orumai received the request").font(.headline)
                Text(TestIdentity.username)
                Text("This test identity cannot sign in.").foregroundStyle(.secondary)
                Button("Cancel test") { [weak self] in self?.cancel(.userCanceled) }
            }.padding()
            #if os(macOS)
            view = NSHostingView(rootView: content)
            preferredContentSize = view.fittingSize
            #else
            let controller = UIHostingController(rootView: content)
            addChild(controller)
            controller.view.frame = view.bounds
            controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(controller.view)
            controller.didMove(toParent: self)
            #endif
        }
    }

    override func loadView() {
        #if os(macOS)
        view = NSView()
        #else
        view = UIView()
        #endif
    }
}
#endif
