import Foundation
import OrumaiCore
import Testing

#if os(macOS)
import CoreImage.CIFilterBuiltins
@testable import OrumaiUI
#endif

struct TOTPQRCodeTests {
    private let seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    private let prefix = "otpauth://totp/"

    @Test func preservesValidatedURIAndShowsOnlyTheDecodedAccount() throws {
        let uri =
            "OTPAUTH://TOTP/Example%20Co%3A%20caf%C3%A9%40example.test"
            + "?%53ecret=\(seed)&issuer=Hidden&digits=7&algorithm=SHA256&period=45"
        let code = try #require(TOTPQRCode(" \n" + uri + "\t"))
        #expect(code.uri == uri)
        #expect(code.label == "Example Co: café@example.test")
        #expect(String(describing: code) == code.label)
    }

    @Test func sanitizesUntrustedLabels() throws {
        func label(_ name: String) throws -> String {
            try #require(TOTPQRCode(prefix + name + "?secret=" + seed)).label
        }
        #expect(try label("Example%0A%09alice") == "Example alice")
        #expect(try label(String(repeating: "a", count: 100)).count == 64)
        for name in [
            "%20", "Example%E2%80%AEevil", "Example%00", "alice%3Fsecret%3D\(seed)",
            "Example:\(seed.lowercased())", "gezd-gnbv%20gy3tqojqGEZDGNBVGY3TQOJQ",
        ] {
            #expect(try label(name) == "Verification code")
        }
    }

    @Test func acceptsOnlySupportedProvisioningURIs() {
        let valid = prefix + "Example?secret=" + seed
        for text in [
            seed, "https://example.test/?secret=\(seed)", "otpauth://hotp/Example?secret=\(seed)&counter=1",
            prefix + "Example?secret=MZ", valid + "&digits=9", valid + "&counter=0",
            valid + "&secret=" + seed, valid + "&algorithm=MD5",
        ] {
            #expect(TOTPQRCode(text) == nil)
        }
    }

    #if os(macOS)
    private func qr(_ payload: String) throws -> CIImage {
        let generator = CIFilter.qrCodeGenerator()
        generator.message = Data(payload.utf8)
        return try #require(generator.outputImage)
    }

    /// Render an in-memory image with a quiet zone around each barcode.
    private func image(_ symbols: [CIImage], scale: CGFloat = 6) throws -> CGImage {
        var canvas = CIImage(color: .white)
        let cell = (symbols.map { $0.extent.width }.max() ?? 0) + 16
        for (index, symbol) in symbols.enumerated() {
            let offset = CGAffineTransform(translationX: CGFloat(index) * cell + 8, y: 8)
            canvas = symbol.transformed(by: offset).composited(over: canvas)
        }
        let bounds = CGRect(x: 0, y: 0, width: CGFloat(symbols.count) * cell, height: cell)
        let scaled = canvas.cropped(to: bounds).samplingNearest()
            .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext(options: [.useSoftwareRenderer: true])
        return try #require(context.createCGImage(scaled, from: scaled.extent))
    }

    @Test func detectsDistinctPayloadsEvenWhenLabelsMatch() throws {
        let a = prefix + "Example?secret=" + seed
        let b = a + "&period=60"
        let fixture = try image([qr(a), qr(b), qr(a)])
        let results = try TOTPQRCode.detect(in: fixture)
        #expect(results.map(\.uri).sorted() == [a, b])
    }

    @MainActor
    @Test func mergesDisplaysAndOnlyAsksForASelectionAfterAMiss() async throws {
        let uri = prefix + "Example?secret=" + seed
        let other = uri + "&digits=7"
        let code = try image([qr(uri)])
        let second = try image([qr(other)])
        let irrelevant = try image([qr("https://example.test/")])
        var selections = 0
        let automatic = try await MacQRScan.findCodes(in: [code, second, code]) {
            selections += 1
            return nil
        }
        #expect(automatic.map(\.uri) == [uri, other])
        #expect(selections == 0)
        let manual = try await MacQRScan.findCodes(in: [irrelevant]) {
            selections += 1
            return code
        }
        #expect(manual.map(\.uri) == [uri])
        #expect(selections == 1)
        let invalid = try await MacQRScan.findCodes(in: [irrelevant]) { irrelevant }
        #expect(invalid.isEmpty)
        await #expect(throws: CancellationError.self) {
            try await MacQRScan.findCodes(in: [irrelevant]) { nil }
        }
    }

    @Test func detectsRotatedQRCodeAmongInvalidAndUnrelatedSymbols() throws {
        let uri = prefix + "Alice?secret=" + seed
        let rotated = try qr(uri).oriented(.right)
        let invalid = try qr(prefix + "Bob?secret=BAD!")
        let other = try qr("https://example.test/")
        for scale: CGFloat in [4, 9] {
            let fixture = try image([invalid, rotated, other], scale: scale)
            #expect(try TOTPQRCode.detect(in: fixture).map(\.uri) == [uri])
        }
    }

    @Test func ignoresOtherBarcodeFormats() throws {
        let generator = CIFilter.aztecCodeGenerator()
        generator.message = Data((prefix + "Alice?secret=" + seed).utf8)
        let fixture = try image([#require(generator.outputImage)])
        #expect(try TOTPQRCode.detect(in: fixture).isEmpty)
    }
    #endif
}
