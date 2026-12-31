import SwiftUI

struct ConnectionForm: View {
    @ObservedObject var client: WorkbenchAPIClient
    @State private var address = ""
    @State private var token = ""
    @State private var error = ""

    var body: some View {
        WorkbenchCard(title: "工作台连接", subtitle: "在 Windows 浏览器打开同一服务，可以继续当前课题。", icon: "network") {
            VStack(alignment: .leading, spacing: 10) {
                TextField("工作台服务地址", text: $address).textFieldStyle(.roundedBorder)
                SecureField("远端访问令牌（本机可留空）", text: $token).textFieldStyle(.roundedBorder)
                HStack {
                    Button("连接") {
                        Task {
                            do { try await client.connect(address, token: token); token = ""; error = "" }
                            catch { self.error = error.localizedDescription }
                        }
                    }.disabled(client.busy)
                    Button("打开浏览器工作台") { NSWorkspace.shared.open(client.baseURL) }
                    if !error.isEmpty { Text(error).foregroundStyle(.red) }
                }
            }
        }.onAppear { address = client.baseURL.absoluteString }
    }
}
