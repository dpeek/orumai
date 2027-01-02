#if os(iOS)
import AuthenticationServices
import OrumaiCore
import SwiftUI
import UIKit

public struct MobileAutoFillSettingsView: View {
    private let settings: AutoFillSettings
    @Environment(\.dismiss) private var dismiss
    @SwiftUI.State private var password = ""
    @SwiftUI.State private var confirmDisable = false
    @SwiftUI.State private var settingsFailed = false
    @SwiftUI.State private var action: Task<Void, Never>?
    @FocusState private var editingPassword: Bool

    public init(settings: AutoFillSettings) {
        self.settings = settings
    }

    private var busy: Bool { settings.isBusy || action != nil }

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent {
                        if busy {
                            ProgressView().accessibilityLabel(
                                settings.isVerifyingDevice ? "Verifying on this iPhone" : "Working")
                        } else if settings.enrolled && settings.systemEnabled {
                            Label("On", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                        } else if settings.enrolled {
                            Text("Finish setup").foregroundStyle(.orange)
                        } else {
                            Text("Off")
                        }
                    } label: {
                        Label("Passwords, Passkeys and Codes", systemImage: "key.fill")
                    }
                    if let email = settings.email {
                        Text(email).foregroundStyle(.secondary).textSelection(.enabled)
                    } else if !busy && settings.message == nil {
                        Text("Tap Done and sign in to Orumai to set up AutoFill on this iPhone.")
                    }
                    if let message = settings.message {
                        Text(message).accessibilityLabel("AutoFill status. " + message)
                        if settings.email == nil && !busy { retry }
                    }
                }

                if settings.email != nil {
                    if settings.enrolled {
                        enrolled
                    } else if let method = settings.method {
                        setup(method)
                    } else if !busy {
                        Section {
                            Text("Set up Face ID or Touch ID in iPhone Settings to use AutoFill.")
                            retry
                        }
                    }
                }

                Section {
                    LabeledContent("Allow Orumai", value: settings.systemEnabled ? "On" : "Off")
                    Button {
                        perform {
                            do {
                                try await ASSettingsHelper.openCredentialProviderAppSettings()
                            } catch {
                                settingsFailed = true
                            }
                        }
                    } label: {
                        Label("Open AutoFill Settings", systemImage: "arrow.up.forward.app")
                    }
                } header: {
                    Text("iPhone Settings")
                } footer: {
                    if !settings.systemEnabled {
                        Text("Select Orumai as an AutoFill provider so iOS can suggest your logins.")
                    }
                }
            }
            .formStyle(.grouped)
            .privacySensitive()
            .disabled(busy)
            .navigationTitle("AutoFill")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        clearPassword()
                        dismiss()
                    }
                }
            }
        }
        .task { await settings.refreshAccount() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) {
            _ in
            Task {
                // Opening Settings may still be completing when iOS returns.
                await action?.value
                guard !settings.isVerifyingDevice else { return }
                await settings.refreshAccount()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) {
            _ in clearPassword()
        }
        .onChange(of: settings.accountRevision) { _, _ in
            clearPassword()
            confirmDisable = false
        }
        .onDisappear {
            clearPassword()
            action?.cancel()
            settings.cancelOperation()
        }
        .alert("Couldn’t open AutoFill settings", isPresented: $settingsFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Open Settings on this iPhone and search for AutoFill.")
        }
    }

    private var retry: some View {
        Button("Retry") { perform { await settings.refreshAccount() } }
    }

    private func setup(_ method: DeviceMethod) -> some View {
        Section {
            SecureField("Master password", text: $password)
                .focused($editingPassword)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(enable)
            Button("Enable AutoFill", action: enable).disabled(password.isEmpty)
        } header: {
            Text("Set Up AutoFill")
        } footer: {
            Text(
                "Each fill requires \(method.title) and an internet connection. For suggestions, Orumai shares websites, usernames and credential identifiers with iOS. Your master password stays on this iPhone."
            )
        }
    }

    private var enrolled: some View {
        Section {
            if let method = settings.method {
                LabeledContent("Verify each fill with", value: method.title)
            }
            Button("Refresh Suggestions") { perform { await settings.refreshSuggestions() } }
                .disabled(!settings.systemEnabled)
            Button("Turn Off AutoFill", role: .destructive) { confirmDisable = true }
                .confirmationDialog(
                    "Turn off AutoFill on this iPhone?", isPresented: $confirmDisable,
                    titleVisibility: .visible
                ) {
                    Button("Turn Off AutoFill", role: .destructive) { perform { await settings.disable() } }
                } message: {
                    Text("This removes device access and suggestions. Your vault items stay unchanged.")
                }
        } footer: {
            Text(
                "Each fill requires an internet connection. After turning on Orumai in iPhone Settings, tap Refresh Suggestions to show your logins."
            )
        }
    }

    private func clearPassword() {
        password = ""
        editingPassword = false
    }

    private func enable() {
        guard !password.isEmpty else { return }
        let secret = password
        perform { await settings.enable(password: secret) }
    }

    private func perform(_ work: @escaping @MainActor () async -> Void) {
        guard !busy else { return }
        clearPassword()
        let revision = settings.accountRevision
        action = Task {
            defer { action = nil }
            guard !Task.isCancelled, revision == settings.accountRevision else { return }
            await work()
        }
    }
}
#endif
