// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Orumai",
    platforms: [.macOS(.v14), .iOS(.v18)],
    products: [
        .library(name: "OrumaiCore", targets: ["OrumaiCore"]),
        .library(name: "OrumaiUI", targets: ["OrumaiUI"]),
    ],
    targets: [
        .target(name: "OrumaiCore"),
        .target(name: "OrumaiUI", dependencies: ["OrumaiCore"]),
        .executableTarget(name: "Orumai", dependencies: ["OrumaiCore", "OrumaiUI"]),
        .testTarget(name: "OrumaiCoreTests", dependencies: ["OrumaiCore", "OrumaiUI"]),
    ]
)
