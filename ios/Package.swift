// swift-tools-version: 6.0
import PackageDescription

// Run the stock, storage and sync tests without a simulator or Firebase credentials.
let package = Package(
    name: "PrescriptionsCore",
    platforms: [.macOS(.v14), .iOS(.v18)],
    targets: [
        .target(name: "PrescriptionsCore", path: "Core"),
        .testTarget(name: "CoreTests", dependencies: ["PrescriptionsCore"], path: "CoreTests")
    ]
)
