import CryptoKit
import Foundation

/// RFC 6238 with the vault's raw Base32 and otpauth provisioning formats.
struct TOTP: Sendable {
    private enum Algorithm: String, Sendable {
        case sha1, sha256, sha512
    }

    private let key: SymmetricKey
    private let algorithm: Algorithm
    private let digits: Int
    let period: Int

    init?(_ seed: String) {
        let text = seed.trimmingCharacters(in: CharacterSet(charactersIn: " \t\n\r\u{B}\u{C}"))
        let parameters: [String: String]
        if text.contains(":") {
            guard let parsed = Self.parameters(text) else { return nil }
            parameters = parsed
        } else {
            parameters = ["secret": text]
        }

        let width = parameters["digits"] ?? "6"
        let step = parameters["period"] ?? "30"
        let hash = parameters["algorithm"] ?? "SHA1"
        guard width.utf8.count == 1, let digits = Int(width), (6...8).contains(digits),
            step.utf8.allSatisfy({ (48...57).contains($0) }), let period = Int(step),
            (1...86400).contains(period), hash.utf8.allSatisfy({ $0 < 128 }),
            let algorithm = Algorithm(rawValue: hash.lowercased()),
            let secret = parameters["secret"], let key = Self.decodeBase32(secret)
        else { return nil }
        self.key = key
        self.algorithm = algorithm
        self.digits = digits
        self.period = period
    }

    private static func parameters(_ text: String) -> [String: String]? {
        let prefix = "otpauth://totp/"
        guard text.prefix(prefix.count).lowercased() == prefix,
            text.utf8.allSatisfy({ $0 > 32 && $0 != 127 && $0 != UInt8(ascii: "#") })
        else { return nil }
        let parts = text.dropFirst(prefix.count).split(
            separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, let label = parts[0].removingPercentEncoding, !label.isEmpty else {
            return nil
        }

        // Decode each component once. A literal "+" is not a space in an otpauth URI.
        var parameters = [String: String]()
        for pair in parts[1].split(separator: "&", omittingEmptySubsequences: false) {
            let fields = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard fields.count == 2, let name = fields[0].removingPercentEncoding?.lowercased(),
                !name.isEmpty, name != "counter", parameters[name] == nil,
                let value = fields[1].removingPercentEncoding
            else { return nil }
            parameters[name] = value
        }
        return parameters
    }

    private static func decodeBase32(_ secret: String) -> SymmetricKey? {
        var bytes = Data()
        bytes.reserveCapacity(secret.utf8.count * 5 / 8)
        defer { bytes.resetBytes(in: bytes.indices) }
        var buffer: UInt16 = 0
        var bits = 0
        var symbols = 0
        var padding = 0
        for byte in secret.utf8 {
            let digit: UInt8
            switch byte {
            case 65...90: digit = byte - UInt8(ascii: "A")
            case 97...122: digit = byte - UInt8(ascii: "a")
            case 50...55: digit = byte - UInt8(ascii: "2") + 26
            case 9...13, 32, UInt8(ascii: "-"): continue
            case UInt8(ascii: "="):
                padding += 1
                continue
            default: return nil
            }
            guard padding == 0 else { return nil }
            symbols += 1
            buffer = (buffer << 5) | UInt16(digit)
            bits += 5
            if bits >= 8 {
                bits -= 8
                bytes.append(UInt8(buffer >> bits))
                buffer &= (1 << bits) - 1
            }
        }
        // RFC 4648 permits only the zero bits needed to finish the last symbol.
        guard !bytes.isEmpty, bits < 5, buffer == 0,
            padding == 0 || (padding <= 6 && (symbols + padding).isMultiple(of: 8))
        else { return nil }
        return SymmetricKey(data: bytes)
    }

    func code(at date: Date) throws -> String {
        let step = (date.timeIntervalSince1970 / Double(period)).rounded(.down)
        guard let counter = UInt64(exactly: step) else { throw VaultError.invalidItem }
        let message = withUnsafeBytes(of: counter.bigEndian) { Data($0) }
        let mac: [UInt8] =
            switch algorithm {
            case .sha1: Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: key))
            case .sha256: Array(HMAC<SHA256>.authenticationCode(for: message, using: key))
            case .sha512: Array(HMAC<SHA512>.authenticationCode(for: message, using: key))
            }
        let offset = Int(mac[mac.count - 1] & 0x0f)
        let value = mac[offset..<(offset + 4)].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) } & 0x7fff_ffff
        return String(("00000000" + String(value)).suffix(digits))
    }
}
