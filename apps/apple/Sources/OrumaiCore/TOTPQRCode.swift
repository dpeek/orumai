import Foundation

#if os(macOS)
import CoreGraphics
import Vision
#endif

public struct TOTPQRCode: Sendable, Equatable, CustomStringConvertible {
    public let uri: String
    public let label: String

    // Interpolating a candidate must never print its provisioning URI.
    public var description: String { label }

    public init?(_ uri: String) {
        let text = uri.trimmingCharacters(in: CharacterSet(charactersIn: " \t\n\r\u{B}\u{C}"))
        let prefix = "otpauth://totp/"
        guard text.prefix(prefix.count).lowercased() == prefix, TOTP(text) != nil else { return nil }
        self.uri = text
        self.label = Self.displayLabel(for: text) ?? "Verification code"
    }

    private static func displayLabel(for uri: String) -> String? {
        guard let parts = URLComponents(string: uri),
            let seed = parts.queryItems?.first(where: { $0.name.lowercased() == "secret" })?.value
        else { return nil }
        let label = parts.path.dropFirst().split(whereSeparator: \.isWhitespace).joined(separator: " ")
        // Treat even the decoded account name as untrusted. Some generators
        // repeat the secret in the path, including with different grouping.
        func ungrouped(_ text: String) -> String {
            text.filter { !$0.isWhitespace && $0 != "-" && $0 != "=" }.uppercased()
        }
        guard !label.isEmpty, label.rangeOfCharacter(from: CharacterSet(charactersIn: "?#%=")) == nil,
            label.rangeOfCharacter(from: .controlCharacters) == nil,
            !label.unicodeScalars.contains(where: { $0.properties.isBidiControl }),
            !ungrouped(label).contains(ungrouped(seed))
        else { return nil }
        return label.count <= 64 ? label : String(label.prefix(63)) + "…"
    }

    #if os(macOS)
    public static func detect(in image: CGImage) throws -> [TOTPQRCode] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])

        var seen = Set<Data>()
        return (request.results ?? []).compactMap { observation in
            guard let payload = observation.payloadStringValue, let code = TOTPQRCode(payload),
                seen.insert(Data(code.uri.utf8)).inserted
            else { return nil }
            return code
        }
    }
    #endif
}
