import SwiftUI

@main
struct ResearchWorkbenchDesktopApp: App {
    private let client = WorkbenchAPIClient()
    private let ui = WorkbenchUIState()

    var body: some Scene {
        WindowGroup("自托管科研 Agent 工作台") {
            MainWorkbenchView(client: client, ui: ui)
                .frame(minWidth: 900, minHeight: 610)
        }
        .defaultSize(width: 1250, height: 820)
        .windowStyle(.titleBar)
        .windowToolbarStyle(.unified(showsTitle: false))
        .commands {
            CommandGroup(replacing: .newItem) {}
        }
    }
}
