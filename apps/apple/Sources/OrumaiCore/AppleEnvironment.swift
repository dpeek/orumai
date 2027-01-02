import Foundation

/// The signed bundle, never a launch argument or a cached session, chooses the server.
public struct AppleEnvironment: Sendable {
    public static let current = Self(
        bundleIdentifier: Bundle.main.bundleIdentifier,
        devPort: Bundle.main.object(forInfoDictionaryKey: "OrumaiDevPort") as? String)

    private static let appID = "com.dpeek.orumai"
    private static let devID = appID + ".dev"
    private static let defaultPort = 1337

    public let origin: URL
    public let isDevelopment: Bool
    public var title: String { isDevelopment ? "Orumai Dev" : "Orumai" }
    public var home: URL { origin.appending(path: "app") }

    init?(bundleIdentifier: String?, devPort: String?) {
        switch bundleIdentifier {
        case Self.appID, Self.appID + ".provider":
            isDevelopment = false
            origin = OrumaiAPI.production
        #if os(macOS)
        case Self.devID, Self.devID + ".provider":
            isDevelopment = true
            let port =
                devPort.flatMap { value -> Int? in
                    guard let port = Int(value), String(port) == value, (1024...65535).contains(port) else {
                        return nil
                    }
                    return port
                } ?? Self.defaultPort
            origin = URL(string: "http://localhost:\(port)")!
        #endif
        default:
            return nil
        }
    }

    public var localServerHint: String? {
        guard isDevelopment, let port = origin.port else { return nil }
        let command = port == Self.defaultPort ? "bun run dev" : "bun run dev --port \(port)"
        return "Check the local server at \(origin.absoluteString). Run “\(command)” in your Orumai checkout."
    }

    public func contains(_ url: URL) -> Bool {
        url.scheme == origin.scheme && url.host == origin.host && url.user == nil && url.password == nil
            && (url.port ?? 443) == (origin.port ?? 443)
    }

    func acceptsKeychainGroup(_ group: String) -> Bool {
        let suffix = (isDevelopment ? Self.devID : Self.appID) + ".autofill"
        #if targetEnvironment(simulator)
        if group == suffix { return true }
        #endif
        let parts = group.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        return parts.count == 2 && parts[1] == suffix && !parts[0].isEmpty
            && parts[0].allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }
}
