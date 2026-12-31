// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ResearchWorkbenchApp",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "ResearchWorkbenchApp", targets: ["ResearchWorkbenchApp"])
    ],
    targets: [
        .executableTarget(
            name: "ResearchWorkbenchApp",
            path: "Sources/ResearchWorkbenchApp"
        ),
        .testTarget(
            name: "ResearchWorkbenchTests",
            dependencies: ["ResearchWorkbenchApp"],
            path: "Tests/ResearchWorkbenchTests"
        )
    ]
)
