#if PROBE_ROUNDTRIP
import AuthenticationServices
import SwiftUI

@main
enum ProbeEntry {
    static func main() {
        #if PROBE_VAULT_SYNC
        if CommandLine.arguments.dropFirst() == ["--sync-vault"] {
            do {
                try ProbeVaultSync.relay()
                return
            } catch {
                // Suppress decoding errors that may include input data.
                exit(1)
            }
        }
        #endif
        RoundtripHost.main()
    }
}

struct RoundtripHost: App {
    var body: some Scene {
        Window("Orumai Probe", id: "probe") { VaultView() }
            .windowResizability(.contentSize)
    }
}

private struct VaultView: View {
    @State private var enabled = false
    @State private var hasKey = false
    @State private var hasEntry = false
    @State private var hasSetup = false
    @State private var busy = false
    @State private var error: String?
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("Disposable passkey", systemImage: "person.badge.key")
                .font(.title.bold())
            #if PROBE_VAULT_SYNC
            Text("Encrypted recovery test with a temporary Orumai vault and iPhone simulator.")
                .fixedSize(horizontal: false, vertical: true)
            #else
            Text("This local test simulates sync flags. The key stays on this Mac.")
                .fixedSize(horizontal: false, vertical: true)
            #endif
            GroupBox {
                VStack(alignment: .leading, spacing: 8) {
                    Text(ProbeAuthenticator.username).font(.headline)
                    Text(ProbeAuthenticator.domain).foregroundStyle(.secondary)
                    Divider()
                    LabeledContent("Verification", value: RoundtripVault.verification)
                    LabeledContent("Provider", value: enabled ? "On" : "Off")
                    #if PROBE_VAULT_SYNC
                    LabeledContent("Vault session", value: hasSetup ? "Present" : "Absent")
                    LabeledContent("Encrypted login", value: hasKey ? "Recovered" : "Absent")
                    #else
                    LabeledContent("Test key", value: hasKey ? "Stored" : "Absent")
                    #endif
                    LabeledContent("AutoFill entry", value: hasEntry ? "Present" : "Absent")
                }.padding(6)
            }
            if let error { Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Button("AutoFill settings") {
                    Task {
                        do { try await ASSettingsHelper.openCredentialProviderAppSettings() } catch {
                            self.error = error.localizedDescription
                        }
                    }
                }
                Button("Refresh") { refresh() }
                Button("Remove test passkey", role: .destructive) { refresh(remove: true) }
                    .disabled(!hasKey && !hasEntry && !hasSetup && error == nil)
            }.disabled(busy)
            Text("After testing, remove the passkey here and turn off PasskeyProbe in AutoFill settings.")
                .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(24)
        .frame(width: 464)
        .onAppear { refresh() }
        .onChange(of: phase) { _, new in if new == .active { refresh() } }
    }

    private func refresh(remove: Bool = false) {
        guard !busy else { return }
        busy = true
        error = nil
        Task { @MainActor in
            defer { busy = false }
            if remove {
                do { try await RoundtripVault.remove() } catch { self.error = error.localizedDescription }
            }
            enabled = await ASCredentialIdentityStore.shared.state().isEnabled
            hasEntry = false
            if enabled { hasEntry = await TestIdentity.publication() != .absent }
            do {
                hasKey = try RoundtripVault.hasKey()
                #if PROBE_VAULT_SYNC
                hasSetup = try RoundtripVault.contains(.setup) || RoundtripVault.contains(.pending)
                #endif
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
#endif
