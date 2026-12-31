import SwiftUI

struct ExtensionSetup: View {
    @ObservedObject var client: WorkbenchAPIClient
    @State private var name = ""
    @State private var summary = ""
    @State private var endpoint = ""
    @State private var parameters = "[]"
    @State private var transport = "streamable_http"
    @State private var note = ""
    @State private var saving = false
    @State private var stages: Set<String> = ["05_experiment"]
    struct Installed: Decodable { struct Entry: Decodable { let id:String }; let `extension`: Entry }
    struct OK: Decodable {}
    var body: some View {
        VStack(alignment:.leading) {
            Text("添加科研技能或工具服务").font(.title2.bold())
            VStack(alignment:.leading,spacing:10) {
                TextField("显示名称（本地技能可沿用原名）",text:$name)
                TextField("用途摘要（选填）",text:$summary)
                DisclosureGroup("适用阶段（已选 " + String(stages.count) + " 项）") {
                    LazyVGrid(columns:[GridItem(.adaptive(minimum:140))],alignment:.leading) {
                        ForEach(client.workflowStages,id:\.key) { step in
                            Toggle(step.name,isOn:Binding(get:{ stages.contains(step.key) },set:{ value in
                                if value { stages.insert(step.key) } else { stages.remove(step.key) }
                            }))
                        }
                    }
                }
                Button("从本机选择技能目录…") {
                    let panel = NSOpenPanel(); panel.canChooseDirectories = true; panel.canChooseFiles = false
                    if panel.runModal() == .OK, let path = panel.url?.path {
                        install(["kind":"skill","scope":"personal","source_type":"local_dir","source_uri":path,"name":name,"config":["description":summary]])
                    }
                }.disabled(!["localhost","127.0.0.1"].contains(client.baseURL.host ?? ""))
                Divider()
                Picker("传输",selection:$transport) { Text("HTTP").tag("streamable_http"); Text("本地进程").tag("stdio") }.pickerStyle(.segmented)
                TextField(transport == "stdio" ? "工作台所在机器的可执行文件路径" : "工具服务地址（HTTP MCP）",text:$endpoint)
                if transport == "stdio" { TextField("命令参数（JSON 数组）",text:$parameters) }
                Button("添加并发现工具") {
                    do {
                        var config:[String:Any] = ["transport":transport,"description":summary]
                        if transport == "stdio" { config["command"] = endpoint; config["args"] = try JSONDecoder().decode([String].self,from:Data(parameters.utf8)) }
                        else { config["url"] = endpoint }
                        install(["kind":"mcp","scope":"personal","name":name,"config":config])
                    } catch { note = error.localizedDescription }
                }.disabled(saving || name.isEmpty || endpoint.isEmpty)
                if !note.isEmpty { Text(note).foregroundStyle(.secondary) }
            }.padding(.top,10).textFieldStyle(.roundedBorder)
        }.padding(15)
    }
    private func install(_ body:[String:Any]) {
        guard !stages.isEmpty else { note = "请选择适用阶段"; return }
        var payload = body
        payload["supported_stages"] = Array(stages).sorted()
        saving = true
        Task { defer { saving = false }
            do {
                let ext:Installed = try await client.request("/api/extensions",method:"POST",body:payload)
                if (body["kind"] as? String) == "mcp" {
                    let _:OK = try await client.request("/api/extensions/" + ext.extension.id + "/invoke",method:"POST",body:["action":"discover"])
                }
                note = "已添加，可从课题输入框的工具菜单选择。"
            } catch { note = error.localizedDescription }
            await client.refreshAll()
        }
    }
}

struct MCPChooser: View {
    @ObservedObject var client: WorkbenchAPIClient
    let item: ExtensionItem
    let onSelect: (String,[String:Any]) -> Void
    struct Tool: Identifiable, Decodable { let name:String; let description:String?; var id:String { name } }
    struct List: Decodable { let tools:[Tool] }
    @State private var tools:[Tool] = []
    @State private var name = ""
    @State private var arguments = "{}"
    @State private var errorText = ""
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text(item.displayName ?? item.name).font(.title2.bold())
            Picker("工具",selection:$name) { ForEach(tools) { t in Text(t.name).tag(t.name) } }
            Text(tools.first { $0.name == name }?.description ?? "").foregroundStyle(.secondary)
            Text("调用参数（JSON 对象）")
            TextEditor(text:$arguments).font(.body.monospaced()).frame(height:120)
            if !errorText.isEmpty { Text(errorText) }
            HStack { Button("取消") { dismiss() }; Spacer(); Button("随下一条指令调用") {
                do {
                    guard let args = try JSONSerialization.jsonObject(with:Data(arguments.utf8)) as? [String:Any] else { throw CocoaError(.propertyListReadCorrupt) }
                    onSelect((item.displayName ?? item.name) + " / " + name, ["extensionId":item.id,"toolName":name,"arguments":args]); dismiss()
                } catch { errorText = error.localizedDescription }
            }.disabled(name.isEmpty) }
        }.padding(20).frame(width:490)
        .task {
            do { let reply:List = try await client.request("/api/extensions/" + item.id + "/invoke",method:"POST",body:["action":"discover"]); tools = reply.tools; name = tools.first?.name ?? "" }
            catch { errorText = error.localizedDescription }
        }
    }
}
