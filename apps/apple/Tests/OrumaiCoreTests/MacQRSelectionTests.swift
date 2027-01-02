#if os(macOS)
import Foundation
import Testing

@testable import OrumaiUI

struct MacQRSelectionTests {
    private let bounds = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let pixels = CGSize(width: 2880, height: 1800)

    @Test func convertsRetinaDragsInEveryDirectionToTopLeftPixels() {
        let expected = CGRect(x: 300, y: 200, width: 500, height: 250)
        for x: CGFloat in [150, 400] {
            for y: CGFloat in [675, 800] {
                let start = CGPoint(x: x, y: y)
                let end = CGPoint(x: 550 - x, y: 1475 - y)
                #expect(
                    MacQRSelection.pixelRect(from: start, to: end, in: bounds, pixels: pixels) == expected)
            }
        }
    }

    @Test func usesImageScaleAndRoundsFractionalEdgesOutward() {
        let area = MacQRSelection.pixelRect(
            from: CGPoint(x: -1198.5, y: 100.25), to: CGPoint(x: -1080.5, y: 300.75),
            in: CGRect(x: -1200, y: 80, width: 1200, height: 800),
            pixels: CGSize(width: 1800, height: 1600))
        #expect(area == CGRect(x: 2, y: 1158, width: 178, height: 402))
    }

    @Test func clipsAtDisplayEdges() {
        let corner = MacQRSelection.pixelRect(
            from: CGPoint(x: 90, y: 840), to: CGPoint(x: -20, y: 1020), in: bounds, pixels: pixels)
        #expect(corner == CGRect(x: 0, y: 0, width: 180, height: 120))
        let full = MacQRSelection.pixelRect(
            from: CGPoint(x: -1, y: -1), to: CGPoint(x: 1450, y: 920), in: bounds, pixels: pixels)
        #expect(full == CGRect(origin: .zero, size: pixels))
    }

    @Test func rejectsClicksLinesAndOffscreenDrags() {
        let start = CGPoint(x: 12, y: 20)
        for end in [start, CGPoint(x: 12, y: 42), CGPoint(x: 60, y: 20)] {
            #expect(MacQRSelection.pixelRect(from: start, to: end, in: bounds, pixels: pixels) == nil)
        }
        let outside = MacQRSelection.pixelRect(
            from: CGPoint(x: -100, y: 70), to: CGPoint(x: -10, y: 110), in: bounds, pixels: pixels)
        #expect(outside == nil)
    }
}
#endif
