// swift-tools-version: 6.2
// Checks that the kiosk's Swift client generates from the API contract
// (packages/contract/openapi.json) without warnings, and compiles (brief 2,
// F4). Not the kiosk app: brief 6 creates that, with its own client. Run
// check.sh; CI runs it when the contract changes.
import PackageDescription

let package = Package(
    name: "ContractCheck",
    dependencies: [
        // Exact versions, with Package.resolved committed for the rest
        // (each at least 7 days old when chosen; see ../README.md).
        .package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.14.4"),
        .package(url: "https://github.com/apple/swift-openapi-runtime", exact: "1.13.4"),
    ],
    targets: [
        .target(
            name: "KioskAPI",
            dependencies: [
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
            ],
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
        // Runs the generated types against Examples/ (brief 3, lead 4).
        .executableTarget(
            name: "ContractRun",
            dependencies: [
                "KioskAPI",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
            ],
            swiftSettings: [.treatAllWarnings(as: .error)]
        ),
    ]
)
