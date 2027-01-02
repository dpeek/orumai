#if !PROBE_ROUNDTRIP
import AuthenticationServices
import SwiftUI

@main
struct ProbeApp: App {
    var body: some Scene {
        WindowGroup("Orumai Probe") {
            ProbeView()
        }
        #if os(macOS)
        .windowResizability(.contentSize)
        #endif
    }
}

private struct ProbeView: View {
    @State private var enabled = false
    @State private var publication = TestIdentity.Publication.absent
    private var hasEntry: Bool { publication == .published || publication == .unverified }
    @State private var busy = false
    @State private var message: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Label("Passkey discovery", systemImage: "person.badge.key")
                .font(.title.bold())
            Text(
                "This test publishes one fictional account to AutoFill. It cannot sign in or save passkeys."
            )
            .fixedSize(horizontal: false, vertical: true)
            GroupBox {
                VStack(alignment: .leading, spacing: 6) {
                    Text(TestIdentity.username).font(.headline)
                    Text(TestIdentity.domain).foregroundStyle(.secondary)
                    if busy {
                        Text("Checking AutoFill…").font(.callout)
                    } else if publication == .unexpected {
                        Text("Unexpected AutoFill entries").font(.callout)
                    } else if publication == .unverified {
                        Text("One entry. Verify the account in Chrome.").font(.callout)
                    } else {
                        Text(
                            enabled ? (hasEntry ? "Identity published" : "Identity absent") : "Provider off"
                        )
                        .font(.callout)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(6)
            }
            if let message {
                Text(message).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Button(
                    enabled ? (hasEntry ? "Remove identity" : "Publish identity") : "Enable provider…"
                ) {
                    perform(enabled ? (hasEntry ? .remove : .publish) : .enable)
                }
                .buttonStyle(.borderedProminent)
                .disabled(publication == .unexpected)
                Button("Refresh") { perform(.refresh) }
            }
            .disabled(busy)
            Button("AutoFill settings") {
                Task {
                    do {
                        try await ASSettingsHelper.openCredentialProviderAppSettings()
                    } catch {
                        message = error.localizedDescription
                    }
                }
            }
            Text("When finished, remove the identity and turn off Orumai Probe in AutoFill settings.")
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(24)
        #if os(macOS)
        .frame(width: 420)
        #endif
        .onAppear { perform(.refresh) }
    }

    private enum Action { case refresh, enable, publish, remove }

    private func perform(_ action: Action) {
        guard !busy else { return }
        busy = true
        message = nil
        Task { @MainActor in
            defer { busy = false }
            if action == .enable {
                _ = await ASSettingsHelper.requestToTurnOnCredentialProviderExtension()
            }
            let store = ASCredentialIdentityStore.shared
            let state = await store.state()
            enabled = state.isEnabled
            guard enabled else {
                publication = .absent
                if action != .refresh {
                    message = "Check Orumai Probe in AutoFill settings, then refresh."
                }
                return
            }

            do {
                if action == .publish {
                    try await store.saveCredentialIdentities([TestIdentity.entry])
                } else if action == .remove {
                    if state.supportsIncrementalUpdates {
                        try await store.removeCredentialIdentities([TestIdentity.entry])
                    } else if await TestIdentity.publication() == .published {
                        // Full updates only. Recheck that the test identity is the sole entry.
                        try await store.replaceCredentialIdentities([] as [any ASCredentialIdentity])
                    } else {
                        message = "Cannot remove a single entry. Turn off Orumai Probe in AutoFill settings."
                    }
                }
            } catch {
                message = error.localizedDescription
            }
            publication = await TestIdentity.publication()
            if message == nil {
                if publication == .unexpected {
                    message =
                        "The probe store differs from the fixture. Turn off Orumai Probe in AutoFill settings."
                } else if action == .publish && !hasEntry {
                    message = "AutoFill returned an empty store. Refresh to check again."
                } else if action == .remove && hasEntry {
                    message = "AutoFill still lists the test identity. Refresh to check again."
                }
            }
        }
    }
}
#endif
