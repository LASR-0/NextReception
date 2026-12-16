// swift-tools-version: 6.2
// The kiosk app's logic, everything but its screens (brief 6): built and
// tested on Linux as well as the Mac, so it's checked without Xcode. The
// Xcode app on the Mac depends on it and adds the screens, the camera and
// the Keychain. Run check.sh; CI runs it when this package changes.
import PackageDescription

let package = Package(
    name: "KioskCore",
    platforms: [.iOS("26.0"), .macOS("26.0")],
    products: [
        .library(name: "KioskCore", targets: ["KioskCore"]),
    ],
    targets: [
        .target(
            name: "KioskCore",
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
        .testTarget(
            name: "KioskCoreTests",
            dependencies: ["KioskCore"],
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
    ]
)
