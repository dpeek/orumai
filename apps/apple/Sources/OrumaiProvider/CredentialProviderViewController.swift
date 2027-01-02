import AuthenticationServices
import LocalAuthentication
import OrumaiCore
import SwiftUI

@Observable @MainActor
private final class Interaction {
    enum Phase {
        case locked, working
        case choose([VaultCredential])
        case failure
    }
    let request: FillRequest
    let session = AutoFillSession()
    var phase = Phase.locked

    init(_ request: FillRequest) {
        self.request = request
    }
}

final class CredentialProviderViewController: ASCredentialProviderViewController {
    private var current: Interaction?
    private var task: Task<Void, Never>?

    #if os(macOS)
    private lazy var hosting = NSHostingView(rootView: AnyView(EmptyView()))

    override func loadView() {
        view = hosting
        preferredContentSize = NSSize(width: 420, height: 320)
    }

    override func viewDidDisappear() {
        super.viewDidDisappear()
        if current != nil { cancel(.userCanceled) }
    }
    #else
    private lazy var hosting = UIHostingController(rootView: AnyView(EmptyView()))
    private var sheetVisible = false

    override func loadView() {
        view = UIView()
        addChild(hosting)
        hosting.view.frame = view.bounds
        hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(hosting.view)
        hosting.didMove(toParent: self)
        NotificationCenter.default.addObserver(
            self, selector: #selector(hostDidEnterBackground),
            name: .NSExtensionHostDidEnterBackground, object: nil)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        sheetVisible = true
        verifyIfReady()
    }

    // iOS can deliver the request before or after presenting the sheet.
    // perform changes the phase synchronously, before the first suspension.
    private func verifyIfReady() {
        guard sheetVisible, let current, case .locked = current.phase,
            current.request.canAutoVerify
        else { return }
        perform(current, nil)
    }

    @objc private func hostDidEnterBackground() {
        if current != nil { cancel(.userCanceled) }
    }

    override func viewDidDisappear(_ animated: Bool) {
        sheetVisible = false
        super.viewDidDisappear(animated)
        if current != nil { cancel(.userCanceled) }
    }
    #endif

    override func provideCredentialWithoutUserInteraction(for request: any ASCredentialRequest) {
        cancel(FillRequest.selected(request) == nil ? .credentialIdentityNotFound : .userInteractionRequired)
    }

    @available(macOS 15, iOS 18, *)
    override func performWithoutUserInteractionIfPossible(passkeyRegistration: ASPasskeyCredentialRequest) {
        cancel(.userInteractionRequired)
    }

    override func prepareInterfaceToProvideCredential(for request: any ASCredentialRequest) {
        present(FillRequest.selected(request))
    }

    override func prepareInterface(forPasskeyRegistration registrationRequest: any ASCredentialRequest) {
        present(FillRequest.registration(registrationRequest))
    }

    override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        present(FillRequest.passwords(for: serviceIdentifiers))
    }

    @available(macOS 15, iOS 18, *)
    override func prepareOneTimeCodeCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
        present(FillRequest.oneTimeCodes(for: serviceIdentifiers))
    }

    override func prepareCredentialList(
        for serviceIdentifiers: [ASCredentialServiceIdentifier],
        requestParameters parameters: ASPasskeyCredentialRequestParameters
    ) {
        #if os(iOS)
        let passwordServices = serviceIdentifiers
        #else
        let passwordServices: [ASCredentialServiceIdentifier] = []
        #endif
        present(
            FillRequest.passkeys(
                domain: parameters.relyingPartyIdentifier, hash: parameters.clientDataHash,
                allowed: parameters.allowedCredentials, passwordServices: passwordServices))
    }

    private func present(_ request: FillRequest?) {
        guard let request else { return cancel(.credentialIdentityNotFound) }
        reset()
        _ = view
        let interaction = Interaction(request)
        current = interaction
        hosting.rootView = AnyView(
            ProviderView(
                interaction: interaction,
                run: { [weak self] credential in self?.perform(interaction, credential) },
                cancel: { [weak self] in
                    guard let self, current === interaction else { return }
                    if case .failure = interaction.phase { return cancel(.failed) }
                    cancel(.userCanceled)
                }))
        #if os(iOS)
        verifyIfReady()
        #endif
    }

    private func reset() {
        guard let current else { return }
        self.current = nil
        task?.cancel()
        task = nil
        hosting.rootView = AnyView(EmptyView())
        Task { await current.session.cancel() }
    }

    private func cancel(_ code: ASExtensionError.Code) {
        reset()
        extensionContext.cancelRequest(withError: ASExtensionError(code))
    }

    private func perform(_ interaction: Interaction, _ credential: VaultCredential?) {
        guard current === interaction else { return }
        switch (interaction.phase, credential) {
        case (.locked, nil): break
        case (.choose(let choices), .some(let value)) where choices.contains(value): break
        default: return
        }
        interaction.phase = .working
        task?.cancel()
        task = Task { [weak self] in
            guard !Task.isCancelled, self?.current === interaction else { return }
            do {
                if let credential {
                    try await self?.provide(credential, for: interaction)
                } else {
                    let values = try await interaction.session.unlock()
                    guard let self, current === interaction else { return }
                    try await unlocked(values, for: interaction)
                }
            } catch {
                guard let self, current === interaction else { return }
                if let error = error as? LAError,
                    [.userCancel, .systemCancel, .appCancel].contains(error.code)
                {
                    return cancel(.userCanceled)
                }
                if #available(macOS 15, iOS 18, *), case VaultCredentialError.excluded = error {
                    return cancel(.matchedExcludedCredential)
                }
                interaction.phase = .failure
                await interaction.session.cancel()
            }
        }
    }

    private func unlocked(_ values: [VaultCredential], for interaction: Interaction) async throws {
        let request = interaction.request
        if case .registration(let hash, let username, let handle, let excluded) = request.kind {
            let result = try await interaction.session.register(
                domain: request.domain, username: username, userHandle: handle, excluded: excluded)
            guard current === interaction else { return }
            reset()
            extensionContext.completeRegistrationRequest(
                using: ASPasskeyRegistrationCredential(
                    relyingParty: request.domain, clientDataHash: hash, credentialID: result.credentialID,
                    attestationObject: result.attestation), completionHandler: nil)
            return
        }
        let choices: [VaultCredential]
        switch request.selection(from: values) {
        case .none:
            return cancel(.credentialIdentityNotFound)
        case .single(let credential):
            #if os(iOS)
            return try await provide(credential, for: interaction)
            #else
            choices = [credential]
            #endif
        case .multiple(let matches):
            choices = matches
        }
        interaction.phase = .choose(choices)
        task = Task { [weak self] in
            try? await Task.sleep(for: .seconds(60))
            guard !Task.isCancelled, let self, current === interaction else { return }
            cancel(.userCanceled)
        }
    }

    private func provide(_ credential: VaultCredential, for interaction: Interaction) async throws {
        guard interaction.request.selection(from: [credential]) == .single(credential) else {
            return cancel(.credentialIdentityNotFound)
        }
        switch credential.kind {
        case .password:
            let password = try await interaction.session.password(for: credential)
            guard current === interaction else { return }
            reset()
            extensionContext.completeRequest(
                withSelectedCredential: ASPasswordCredential(user: credential.username, password: password),
                completionHandler: nil)
        case .oneTimeCode:
            guard #available(macOS 15, iOS 18, *) else { return cancel(.credentialIdentityNotFound) }
            let code = try await interaction.session.oneTimeCode(for: credential)
            guard current === interaction else { return }
            reset()
            extensionContext.completeOneTimeCodeRequest(
                using: ASOneTimeCodeCredential(code: code), completionHandler: nil)
        case .passkey(let id, let handle):
            guard case .assertion(let hash, _) = interaction.request.kind else {
                return cancel(.credentialIdentityNotFound)
            }
            let result = try await interaction.session.assertion(for: credential, clientDataHash: hash)
            guard current === interaction else { return }
            reset()
            extensionContext.completeAssertionRequest(
                using: ASPasskeyAssertionCredential(
                    userHandle: handle, relyingParty: credential.domain, signature: result.signature,
                    clientDataHash: hash, authenticatorData: result.authenticatorData, credentialID: id),
                completionHandler: nil)
        }
    }
}

private struct ProviderView: View {
    let interaction: Interaction
    let run: (VaultCredential?) -> Void
    let cancel: () -> Void

    private var title: String {
        switch interaction.request.kind {
        case .password: "Fill password"
        case .oneTimeCode: "Fill verification code"
        case .assertion: interaction.request.passwordHost == nil ? "Sign in with passkey" : "Sign in"
        case .registration: "Create passkey"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("Orumai", systemImage: "person.badge.key").foregroundStyle(.secondary)
            Text(title).font(.title2.bold())
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(verbatim: interaction.request.passwordHost ?? interaction.request.domain).font(
                        .headline)
                    switch interaction.phase {
                    case .locked:
                        if case .registration(_, let username, _, _) = interaction.request.kind {
                            Text(verbatim: username).privacySensitive()
                            Button("Verify and create passkey") { run(nil) }.buttonStyle(.borderedProminent)
                        } else {
                            #if os(iOS)
                            ProgressView("Verifying…")
                            #else
                            Button("Unlock Orumai") { run(nil) }.buttonStyle(.borderedProminent)
                            #endif
                        }
                    case .working:
                        ProgressView("Verifying…")
                    case .choose(let choices):
                        Text("Choose an account").foregroundStyle(.secondary)
                        ForEach(choices, id: \.recordID) { credential in
                            Button {
                                run(credential)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: credential.username)
                                        .privacySensitive()
                                        .fixedSize(horizontal: false, vertical: true)
                                    if case .assertion = interaction.request.kind,
                                        interaction.request.passwordHost != nil
                                    {
                                        let method = credential.kind == .password ? "Password" : "Passkey"
                                        Text("\(method) · \(credential.domain)").font(.caption)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }.buttonStyle(.bordered)
                        }
                    case .failure:
                        Text(
                            "Couldn’t complete AutoFill. Check your connection and open Orumai to verify your AutoFill settings."
                        )
                        .foregroundStyle(.secondary)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if case .failure = interaction.phase {
                Button("Close", action: cancel).keyboardShortcut(.cancelAction)
            } else {
                Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
            }
        }.padding(24)
    }
}
