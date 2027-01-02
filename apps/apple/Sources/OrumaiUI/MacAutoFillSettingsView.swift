#if os(macOS)
import AppKit
import AuthenticationServices
import OrumaiCore
import SwiftUI

private typealias ViewState<Value> = SwiftUI.State<Value>

public struct MacAutoFillSettingsView: View {
    private let settings: AutoFillSettings
    private let openAccount: @MainActor () -> Void
    private let appName = AppleEnvironment.current?.title ?? "Orumai"
    @ViewState private var password = ""
    @ViewState private var confirmDisable = false
    @ViewState private var settingsFailed = false

    public init(settings: AutoFillSettings, openAccount: @escaping @MainActor () -> Void) {
        self.settings = settings
        self.openAccount = openAccount
    }

    private var autoFillTitle: String {
        if #available(macOS 15, *) { return "Passwords, Passkeys and Codes" }
        return "Passwords and Passkeys"
    }

    public var body: some View {
        Form {
            Section {
                HStack(spacing: 12) {
                    Image(systemName: "key.fill")
                        .font(.title2).foregroundStyle(.tint).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("AutoFill on This Mac").font(.headline).accessibilityAddTraits(.isHeader)
                        if let email = settings.email {
                            Text(email).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                        }
                    }
                    Spacer()
                    if settings.isBusy {
                        ProgressView().controlSize(.small)
                            .accessibilityLabel(
                                settings.isVerifyingDevice ? "Verifying on this Mac" : "Working")
                    } else if settings.enrolled && settings.systemEnabled {
                        Label("On", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    } else if settings.enrolled {
                        Label("Finish setup", systemImage: "exclamationmark.circle").foregroundStyle(.orange)
                    } else {
                        Text("Off").foregroundStyle(.secondary)
                    }
                }
                if let message = settings.message {
                    Text(message).fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel("AutoFill status. " + message)
                }
                if settings.email == nil && !settings.isBusy {
                    if settings.message == nil {
                        Text("Sign in to \(appName) in the main window to set up AutoFill.")
                    }
                    HStack {
                        Button("Open Main Window", action: openAccount)
                        Spacer()
                        if settings.message != nil {
                            Button("Retry") { Task { await settings.refreshAccount() } }
                        }
                    }
                }
            }

            if settings.email != nil {
                Section(autoFillTitle) {
                    if settings.enrolled {
                        enrolled
                    } else if let method = settings.method {
                        setup(method)
                    } else if !settings.isBusy {
                        Text("Device authentication is unavailable. Check your Mac’s security settings.")
                        Button("Retry") { Task { await settings.refreshAccount() } }
                    }
                }
                .disabled(settings.isBusy)
            }

            Section {
                HStack {
                    LabeledContent("Allow \(appName) in macOS", value: settings.systemEnabled ? "On" : "Off")
                    Button("Open System Settings…", action: openSettings)
                        .disabled(settings.isBusy)
                }
                if !settings.systemEnabled {
                    Text("Select \(appName) as an AutoFill provider so macOS can suggest your logins.")
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .privacySensitive()
        .onChange(of: settings.accountRevision) { _, _ in
            password = ""
            confirmDisable = false
        }
        .onDisappear { password = "" }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willResignActiveNotification)) {
            _ in password = ""
        }
        .alert("Couldn’t open System Settings", isPresented: $settingsFailed) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("Open System Settings and search for AutoFill.")
        }
    }

    @ViewBuilder private func setup(_ method: DeviceMethod) -> some View {
        Text("Each fill requires \(method.title) and an internet connection.")
        SecureField("Master password", text: $password)
        VStack(alignment: .trailing, spacing: 12) {
            Text(
                "Enabling AutoFill shares websites, usernames and credential identifiers with macOS for suggestions. Your master password stays on this Mac."
            )
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            Button("Enable AutoFill", action: enable)
                .keyboardShortcut(.defaultAction)
                .disabled(password.isEmpty)
        }
    }

    @ViewBuilder private var enrolled: some View {
        if let method = settings.method {
            LabeledContent("Verify each fill with", value: method.title)
        }
        HStack {
            Button("Turn Off AutoFill…", role: .destructive) { confirmDisable = true }
                .confirmationDialog(
                    "Turn off AutoFill on this Mac?", isPresented: $confirmDisable, titleVisibility: .visible
                ) {
                    Button("Turn Off AutoFill", role: .destructive) {
                        Task { await settings.disable() }
                    }
                } message: {
                    Text("This removes device access and suggestions. Your vault items stay unchanged.")
                }
            Spacer()
            Button("Refresh Suggestions") { Task { await settings.refreshSuggestions() } }
                .disabled(!settings.systemEnabled)
        }
    }

    private func enable() {
        guard !password.isEmpty, !settings.isBusy else { return }
        let secret = password
        let revision = settings.accountRevision
        password = ""
        Task {
            guard settings.accountRevision == revision else { return }
            await settings.enable(password: secret)
        }
    }

    private func openSettings() {
        password = ""
        Task {
            do {
                try await ASSettingsHelper.openCredentialProviderAppSettings()
            } catch {
                settingsFailed = true
            }
        }
    }
}
#endif
