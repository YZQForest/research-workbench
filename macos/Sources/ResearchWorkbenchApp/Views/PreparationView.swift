import SwiftUI

struct PreparationView: View {
    @ObservedObject var client: WorkbenchAPIClient
    struct Skill: Decodable { let slug, name, summary: String; let installed: Bool }
    struct Setup: Decodable { let prompt: String; let skills: [Skill] }
    @State private var prompt = ""
    @State private var skills: [Skill] = []
    @State private var message = ""
    @State private var pending = false
    private func load() async throws {
        let setup: Setup = try await client.request("/api/setup")
        prompt = setup.prompt
        skills = setup.skills
    }
    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        pending = true
        message = ""
        Task { defer { pending = false }; do { try await operation() } catch { message = error.localizedDescription } }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("技能工具安装与自定义系统提示词").font(.title.bold())
            Text("自定义系统提示词").font(.headline)
            TextEditor(text: $prompt).frame(minHeight: 70).border(.secondary.opacity(0.3))
                .accessibilityLabel("填写研究规范、输出格式或语言偏好")
            Button("保存提示词") { perform {
                let _: Setup = try await client.request("/api/setup", method:"PUT", body:["prompt":prompt])
                message = "已保存，下一次执行时生效"
            }}.disabled(prompt.utf16.count > 8000)
            Text("推荐科研技能").font(.headline)
            LazyVGrid(columns:[GridItem(.adaptive(minimum:260))],alignment:.leading) {
                ForEach(skills,id:\.slug) { skill in
                    VStack(alignment:.leading,spacing:6) {
                        HStack { Text(skill.name).bold(); Spacer()
                            Button(skill.installed ? "已安装" : "安装") { perform {
                                _ = try await client.requestData("/api/setup/install",method:"POST",body:["slug":skill.slug])
                                let setup: Setup = try await client.request("/api/setup")
                                skills = setup.skills
                                await client.refreshAll()
                            }}.disabled(skill.installed)
                        }
                        Text(skill.summary).foregroundStyle(.secondary)
                        if skill.installed {Button("安装 Python 依赖"){perform{
                            message = "正在准备 "+skill.name+" 的运行环境"
                            try await Self.install(skill.slug)
                            message = "依赖已就绪 · ~/reaserchworkbench/.venv"
                        }}}

                    }.padding(12).background(.indigo.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
                }
            }
            DisclosureGroup("课题运行依赖") {
                ForEach(client.doctorReport?.items ?? []) { item in
                    HStack { VStack(alignment:.leading){Text(item.name);Text(item.purpose).font(.caption).foregroundStyle(.secondary)}
                        Spacer()
                        if item.status == "ready" {Text("已就绪")}
                        else if item.status == "needs_auth" {Text(item.fixPlan).textSelection(.enabled)}
                        else { Button("安装") { perform {
                            message = "正在安装 "+item.name
                            try await Self.install(item.id)
                            client.doctorReport = try await client.request("/api/env/doctor?refresh=1")
                            message = "已重新检测 "+item.name
                        }} }
                    }.padding(.vertical,4)
                }
            }
            if !message.isEmpty {Text(message).textSelection(.enabled)}
        }.disabled(pending).task {do {try await load()}catch{message=error.localizedDescription}}
    }
    private static let packages = ["matplotlib":["matplotlib","numpy"],"scikit-learn":["scikit-learn","pandas"],"statistical-analysis":["scipy","statsmodels","pandas"],"polars":["polars"],"networkx":["networkx"],"sympy":["sympy"],"seaborn":["seaborn"]]
    static func install(_ id:String) async throws {
        let args = ["git":["git"],"python3":["python"],"uv":["uv"],"node":["node"],"codex":["--cask","codex"],"gh":["gh"],"ffmpeg":["ffmpeg"],"docker":["--cask","docker"],"latex":["--cask","mactex-no-gui"]]
        let packages = Self.packages[id]
        let tool = id == "mlflow" || packages != nil ? "uv" : "brew"
        let arguments = id == "mlflow" ? ["tool","install","mlflow"] : ["install"] + (args[id] ?? [])
        try await Task.detached {
            guard packages != nil || id == "mlflow" || args[id] != nil,
                  let executable = ["/opt/homebrew/bin/","/usr/local/bin/",NSHomeDirectory()+"/.local/bin/"].map({$0+tool}).first(where:FileManager.default.isExecutableFile(atPath:)) else {
                throw NSError(domain:"Setup",code:1,userInfo:[NSLocalizedDescriptionKey:"请先安装 "+tool])
            }
            func run(_ command:[String]) throws {
            let process=Process()
            process.executableURL=URL(fileURLWithPath:executable);process.arguments=command
            let pipe=Pipe();process.standardOutput=pipe;process.standardError=pipe
            try process.run()
            let result=pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            if process.terminationStatus != 0 {throw NSError(domain:"Setup",code:Int(process.terminationStatus),userInfo:[NSLocalizedDescriptionKey:String(decoding:result.suffix(1800),as:UTF8.self)])}
            }
            if let packages {
                let env = NSHomeDirectory()+"/reaserchworkbench/.venv"
                if !FileManager.default.isExecutableFile(atPath:env+"/bin/python") { try run(["venv",env]) }
                try run(["pip","install","--python",env+"/bin/python"]+packages)
            } else { try run(arguments) }
        }.value
    }
}
