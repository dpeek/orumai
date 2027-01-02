#if PROBE_ROUNDTRIP
import AuthenticationServices
import CryptoKit
import LocalAuthentication
import SwiftUI

// Only the disposable one-user RP can get an interactive request.
enum ProbeOperation {
    case register(Data)
    case sign([Data], Data)

    var isRegistration: Bool {
        if case .register = self { return true }
        return false
    }

    static func request(_ request: any ASCredentialRequest, register: Bool) -> Self? {
        guard let passkey = request as? ASPasskeyCredentialRequest,
            let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity,
            identity.relyingPartyIdentifier == ProbeAuthenticator.domain,
            identity.userHandle == ProbeAuthenticator.userHandle,
            identity.userName == ProbeAuthenticator.username, passkey.clientDataHash.count == 32
        else { return nil }
        if register {
            guard request.type == .passkeyRegistration,
                passkey.supportedAlgorithms.contains(where: { $0.rawValue == -7 }),
                passkey.excludedCredentials?.isEmpty != false
            else { return nil }
            return .register(passkey.clientDataHash)
        }
        guard request.type == .passkeyAssertion, ProbeAuthenticator.isValidID(identity.credentialID)
        else { return nil }
        return .sign([identity.credentialID], passkey.clientDataHash)
    }
}

final class CredentialProviderViewController: ASCredentialProviderViewController {
    private var operation: ProbeOperation?
    private var verifying = false
    private var hosting: NSHostingView<AnyView>!

    override func loadView() {
        hosting = NSHostingView(rootView: AnyView(EmptyView()))
        view = hosting
    }

    override func provideCredentialWithoutUserInteraction(for request: any ASCredentialRequest) {
        cancel(
            ProbeOperation.request(request, register: false) == nil
                ? .credentialIdentityNotFound : .userInteractionRequired)
    }

    override func prepareInterfaceToProvideCredential(for request: any ASCredentialRequest) {
        present(ProbeOperation.request(request, register: false))
    }

    override func prepareInterface(forPasskeyRegistration registrationRequest: any ASCredentialRequest) {
        present(ProbeOperation.request(registrationRequest, register: true))
    }

    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        cancel(.credentialIdentityNotFound)
    }

    override func prepareCredentialList(
        for serviceIdentifiers: [ASCredentialServiceIdentifier],
        requestParameters parameters: ASPasskeyCredentialRequestParameters
    ) {
        guard parameters.relyingPartyIdentifier == ProbeAuthenticator.domain,
            parameters.clientDataHash.count == 32,
            parameters.allowedCredentials.isEmpty
                || parameters.allowedCredentials.contains(where: ProbeAuthenticator.isValidID)
        else { return cancel(.credentialIdentityNotFound) }
        present(.sign(parameters.allowedCredentials, parameters.clientDataHash))
    }

    private func present(_ request: ProbeOperation?) {
        guard let request else { return cancel(.credentialIdentityNotFound) }
        operation = request
        render()
    }

    private func render(_ message: String? = nil) {
        guard let operation else { return }
        _ = view
        let title = operation.isRegistration ? "Create test passkey" : "Sign in with test passkey"
        hosting.rootView = AnyView(
            VStack(alignment: .leading, spacing: 12) {
                Label(title, systemImage: "person.badge.key").font(.title2.bold())
                Text(ProbeAuthenticator.username).font(.headline)
                Text(ProbeAuthenticator.domain).foregroundStyle(.secondary)
                if let message {
                    Text(message).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                } else {
                    Text("Orumai Probe • " + RoundtripVault.verification)
                }
                HStack {
                    Button("Cancel") { [weak self] in self?.cancel(.userCanceled) }
                    Spacer()
                    Button("Verify in macOS") { [weak self] in self?.verify() }.buttonStyle(
                        .borderedProminent)
                }.disabled(verifying)
            }.padding(24).frame(width: 390)
        )
        preferredContentSize = hosting.fittingSize
    }

    private func cancel(_ code: ASExtensionError.Code) {
        extensionContext.cancelRequest(withError: ASExtensionError(code))
    }

    private func verify() {
        guard let operation, !verifying else { return }
        verifying = true
        render()
        Task { @MainActor in
            let context = LAContext()
            defer { context.invalidate() }
            do {
                guard await ASCredentialIdentityStore.shared.state().isEnabled else {
                    throw RoundtripVault.Failure.unavailable
                }
                let stored = try RoundtripVault.hasKey()
                switch operation {
                case .register:
                    guard !stored, await TestIdentity.publication() == .absent else {
                        throw RoundtripVault.Failure.existing
                    }
                case .sign:
                    guard stored else { throw RoundtripVault.Failure.invalid }
                }
                let reason =
                    operation.isRegistration
                    ? "Create a disposable passkey for probe@orumai.test on passkeys.orumai.test"
                    : "Use the Orumai test passkey for probe@orumai.test on passkeys.orumai.test"
                guard try await context.evaluatePolicy(RoundtripVault.policy, localizedReason: reason)
                else { return cancel(.userCanceled) }
                switch operation {
                case .register(let hash):
                    try await register(hash: hash, context: context)
                case .sign(let allowed, let hash):
                    try sign(allowed: allowed, hash: hash, context: context)
                }
            } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
                cancel(.userCanceled)
            } catch {
                verifying = false
                render(error.localizedDescription)
            }
        }
    }

    private func register(hash: Data, context: LAContext) async throws {
        let id = try ProbeAuthenticator.newCredentialID()
        let key = P256.Signing.PrivateKey()
        let attestation = try ProbeAuthenticator.attestation(credentialID: id, publicKey: key.publicKey)
        try await RoundtripVault.save(key, id: id, context: context)
        do {
            try await ASCredentialIdentityStore.shared.saveCredentialIdentities([RoundtripVault.identity(id)])
        } catch {
            try RoundtripVault.deleteKey()
            throw error
        }
        let result = ASPasskeyRegistrationCredential(
            relyingParty: ProbeAuthenticator.domain, clientDataHash: hash, credentialID: id,
            attestationObject: attestation)
        extensionContext.completeRegistrationRequest(using: result, completionHandler: nil)
    }

    private func sign(allowed: [Data], hash: Data, context: LAContext) throws {
        let (id, key) = try RoundtripVault.unlock(context: context)
        guard allowed.isEmpty || allowed.contains(id) else { throw RoundtripVault.Failure.invalid }
        let result = try ProbeAuthenticator.assertion(credentialID: id, clientDataHash: hash, privateKey: key)
        let credential = ASPasskeyAssertionCredential(
            userHandle: ProbeAuthenticator.userHandle, relyingParty: ProbeAuthenticator.domain,
            signature: result.signature, clientDataHash: hash, authenticatorData: result.authenticatorData,
            credentialID: id)
        extensionContext.completeAssertionRequest(using: credential, completionHandler: nil)
    }
}
#endif
