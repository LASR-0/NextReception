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
    dependencies: [
        // Apple's only (D124), exact, with Package.resolved committed for
        // the rest; each at least 7 days old when chosen (../README.md).
        .package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.14.4"),
        .package(url: "https://github.com/apple/swift-openapi-runtime", exact: "1.13.4"),
        .package(url: "https://github.com/apple/swift-openapi-urlsession", exact: "1.4.0"),
        .package(url: "https://github.com/apple/swift-http-types", exact: "1.8.0"),
    ],
    targets: [
        // The client is generated at build time from openapi.json, a link to
        // the committed contract (packages/contract/openapi.json), so it's
        // always the contract the app is built with.
        .target(
            name: "KioskCore",
            dependencies: [
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ],
            swiftSettings: [.treatAllWarnings(as: .error)],
            plugins: [
                .plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator"),
            ]
        ),
        .testTarget(
            name: "KioskCoreTests",
            dependencies: [
                "KioskCore",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ],
            // Read by path, so the contract's tests can read it too.
            exclude: ["answer-cases.json"],
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
    ]
)
