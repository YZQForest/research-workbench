import Foundation

@MainActor
public final class WorkbenchAPIClient: ObservableObject {
    struct Favorites:Decodable {let ids:[String]}
    @Published var favorites:Set<String>=[]
    func favoriteChoices()->[(String,ModelChoice)] {
        providers.filter(\.available).flatMap{p in (p.models ?? []).filter{favorites.contains(p.id+"/"+$0.id)}.map{(p.id,$0)}}
    }
    @Published public var baseURL: URL
    @Published public var projects: [ResearchProject] = []
    @Published public var activeProjectDetail: ProjectDetail?
    @Published public var activeStageKey: String = "01_topic"
    @Published public var activeCandidateMarkdown: String = "尚未选择或生成候选版本。"
    @Published public var servers: [ServerProfile] = []
    struct PromptBook: Decodable {
        struct Global: Decodable { let content:String }
        struct Step: Decodable { let goal:String; let procedure:String; let verification:String; let pauseCondition:String }
        let version:String; let global:Global; let stages:[String:Step]
    }
    @Published var promptBook: PromptBook?
    @Published var workflowStages: [StageMeta] = []
    @Published public var providers: [ProviderProfile] = []
    @Published public var extensions: [ExtensionItem] = []
    @Published public var popularSkills: [PopularSkillEntry] = []
    @Published public var doctorReport: EnvDoctorReport?
    @Published public var statusMessage: String = "正在连接本地科研工作台服务..."

    @Published var busy = false
    @Published var ready = false
    @Published var selectedID = ""
    @Published var previewReady = false
    private var desiredProject = ""
    public init(baseURLString: String = ProcessInfo.processInfo.environment["WORKBENCH_URL"] ?? "http://127.0.0.1:18920") {
        self.baseURL = URL(string: baseURLString)!
    }

    func connect(_ address: String, token: String) async throws {
        guard let url = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = url.host, url.scheme == "https" || (url.scheme == "http" && ["localhost","127.0.0.1"].contains(host)),
              url.user == nil, url.password == nil, url.query == nil else { throw URLError(.badURL) }
        let base = url.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if !token.isEmpty && !KeychainStore.shared.save(secret: token, forAccount: base) { throw CocoaError(.fileWriteNoPermission) }
        baseURL = URL(string:base)!
        UserDefaults.standard.set(base, forKey:"workbenchServerURL")
        activeProjectDetail = nil; projects = []; selectedID = ""; ready = false
        await refreshAll()
    }

    func request<T: Decodable>(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> T {
        let data = try await requestData(path, method: method, body: body)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func requestData(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        guard let url = URL(string: path, relativeTo: baseURL) else {
            throw URLError(.badURL)
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 240
        if path == "/api/local/model-connection" {
            guard LocalService.ownedURL == baseURL else { throw URLError(.userAuthenticationRequired) }
            req.setValue(LocalService.sessionID, forHTTPHeaderField:"X-Workbench-Desktop")
        }
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !["localhost","127.0.0.1"].contains(baseURL.host ?? ""), let token = KeychainStore.shared.read(forAccount: baseURL.absoluteString) {
            req.setValue(token, forHTTPHeaderField: "X-Workbench-Token")
        }
        if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: req)
        if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            throw NSError(domain: "Workbench", code: http.statusCode, userInfo: [NSLocalizedDescriptionKey: (json?["message"] ?? json?["error"]) as? String ?? "HTTP " + String(http.statusCode)])
        }
        return data
    }

    public func refreshAll() async {
        do {
            try await LocalService.prepare(at: baseURL)
            struct ProjectsResp: Decodable { let projects: [ResearchProject] }
            struct ServersResp: Decodable { let servers: [ServerProfile] }
            struct ProvidersResp: Decodable { let providers: [ProviderProfile] }
            struct ExtensionsResp: Decodable {
                let extensions: [ExtensionItem]
                let popularCatalog: [PopularSkillEntry]
            }

            let saved:Favorites = try await request("/api/model-favorites"); favorites=Set(saved.ids)
            let pRes: ProjectsResp = try await request("/api/projects")

            let prRes: ProvidersResp = try await request("/api/providers")
            let eRes: ExtensionsResp = try await request("/api/extensions?viewer=local_mac")
            let dRes: EnvDoctorReport = try await request("/api/env/doctor")

            struct Workflow: Decodable { let stages:[StageMeta]; let prompts:PromptBook }
            let workflow:Workflow = try await request("/api/workflow/stages")
            self.promptBook = workflow.prompts
            self.workflowStages = workflow.stages
            self.ready = true
            self.projects = pRes.projects
            self.servers = []
            self.providers = prRes.providers
            self.extensions = eRes.extensions
            self.popularSkills = eRes.popularCatalog
            self.doctorReport = dRes
            self.statusMessage = "工作台已就绪（\(baseURL.absoluteString)）"

            if let currentId = activeProjectDetail?.id {
                await loadProject(id: currentId)
            } else if let first = projects.first(where: { $0.id == UserDefaults.standard.string(forKey: "recentProject") }) ?? projects.first {
                await loadProject(id: first.id)
            }
        } catch {
            self.ready = false
            self.statusMessage = "未能连接服务端（\(baseURL.absoluteString)）：\(error.localizedDescription)"
        }
    }

    public func loadProject(id: String) async {
        desiredProject = id
        struct DetailResp: Decodable { let project: ProjectDetail }
        do {
            let res: DetailResp = try await request("/api/projects/\(id)")
            guard desiredProject == id else { return }
            if activeProjectDetail?.id != id {
                let previous = UserDefaults.standard.string(forKey: "stage." + id) ?? res.project.runs?.first?.stage_key
                activeStageKey = res.project.stages.first(where: { $0.id == previous })?.id ?? res.project.stages.first(where: { $0.status == "awaiting_review" })?.stage_key ?? res.project.stages.first(where: { $0.status == "ready" })?.stage_key ?? "01_topic"
                selectedID = ""
            }
            UserDefaults.standard.set(id, forKey: "recentProject")
            UserDefaults.standard.set(activeStageKey, forKey: "stage." + id)
            self.activeProjectDetail = res.project
            if let firstCand = res.project.candidates.first(where: { $0.stage_key == activeStageKey && $0.id == selectedID }) ?? res.project.candidates.first(where: { $0.stage_key == activeStageKey }) {
                await loadCandidateContent(projectId: id, candidateId: firstCand.id)
            } else {
                selectedID = ""; previewReady = false
                self.activeCandidateMarkdown = "本阶段尚无成果。发送研究指令后，可在这里阅读和审核。"
            }
        } catch {
            self.statusMessage = "加载课题失败：\(error.localizedDescription)"
        }
    }

    public func loadCandidateContent(projectId: String, candidateId: String) async {
        selectedID = candidateId; previewReady = false
        struct ContentResp: Decodable { let markdown: String }
        do {
            let res: ContentResp = try await request("/api/projects/\(projectId)/candidate-content?candidateId=\(candidateId)")
            guard selectedID == candidateId && desiredProject == projectId else { return }
            self.activeCandidateMarkdown = res.markdown
            previewReady = true
        } catch {
            guard selectedID == candidateId else { return }
            self.activeCandidateMarkdown = "读取交接文档失败：\(error.localizedDescription)"
        }
    }

    public func createProject(title: String, direction: String, mode: String = "cross_device", provider: String = "", model: String = "", startingStage: String = "01_topic", researchPath:String = "adaptive") async {
        struct CreateResp: Decodable { let project: ProjectDetail }
        do {
            var config: [String: Any] = [
                "title": title,
                "direction": direction, "researchPath":researchPath,
                "mode": mode
            ]
            if !provider.isEmpty && !model.isEmpty { config["defaultProviderId"] = provider; config["defaultModelId"] = model }
            let res: CreateResp = try await request("/api/projects", method: "POST", body: config)
            activeStageKey = startingStage; selectedID = ""
            self.activeProjectDetail = res.project
            self.statusMessage = "已创建课题：\(res.project.title)"
            await refreshAll()
        } catch {
            self.statusMessage = "创建课题失败：\(error.localizedDescription)"
        }
    }

    public func runStage(projectId: String, stageKey: String, providerId: String, toolLabel: String, instruction: String, model: String = "", skill: String = "", materials: [String] = [], effort: String = "", script: URL? = nil, mcp: [String:Any]? = nil, action: String = "", excerpt: String = "", guided:Bool = false) async -> Bool {
        guard !busy else { return false }; busy = true
        defer { busy = false }
        let observer = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, desiredProject == projectId else { break }
                struct Snapshot: Decodable { let project: ProjectDetail }
                if let snap: Snapshot = try? await request("/api/projects/" + projectId), !Task.isCancelled, desiredProject == projectId {
                    activeProjectDetail = snap.project
                }
            }
        }
        defer { observer.cancel() }
        struct RunResp: Decodable { let ok: Bool; let versionNum: Int?; let candidateId: String?; let message: String?; let error: String? }
        do {
            var body: [String:Any] = [
                "stageKey": stageKey,
                "providerId": providerId,
                "toolLabel": toolLabel, "modelId": model, "tools": skill.isEmpty ? ["model"] : [skill],
                "parentCandidateId": selectedID, "materialIds": materials, "reasoningEffort": effort,
                "guided":guided, "actionId": action, "sourceExcerpt": excerpt, "userInstruction": instruction
            ]
            if let mcp { body["mcpCall"] = mcp }
            if let script {
                body["scriptExecution"] = ["command":"python3", "args":[script.path], "cwd":script.deletingLastPathComponent().path]
            }
            let res: RunResp = try await request("/api/projects/\(projectId)/run", method: "POST", body: body)
            self.statusMessage = res.ok
                ? "已生成候选 v\(res.versionNum ?? 1)，停在人工审核点"
                : "执行未完成：\(res.message ?? res.error ?? "未知错误")"
            if desiredProject == projectId && activeStageKey == stageKey { selectedID = res.candidateId ?? ""; await loadProject(id: projectId) }
            return res.ok
        } catch {
            self.statusMessage = "运行阶段失败：\(error.localizedDescription)"
        }
        return false
    }

    public func approveCandidate(projectId: String, stageKey: String, candidateId: String, action: String, rationale: String, nextProvider: String = "", nextModel: String = "") async {
        guard !busy else { return }; busy = true
        defer { busy = false }
        struct NextRun: Decodable { let ok: Bool; let error: String?; let candidateId: String? }
        struct ApproveResp: Decodable { let ok: Bool; let deduplicated: Bool?; let message: String?; let nextRunResult: NextRun?; let nextStageKey: String?; let needsInput: Bool? }
        do {
            let res: ApproveResp = try await request("/api/projects/\(projectId)/approve", method: "POST", body: [
                "stageKey": stageKey,
                "candidateId": candidateId,
                "action": action,
                "rationale": rationale, "nextRunOptions": ["providerId":nextProvider, "modelId":nextModel, "useStageDesk":true],
                "deviceId": "macos_native_app"
            ])
            self.statusMessage = res.ok
                ? (res.deduplicated == true ? "该候选已被其他设备批准（幂等防重）" : "审核已批准并写入工作区与 Git 快照")
                : (res.message ?? "审核未通过")
            if res.needsInput == true, let key = res.nextStageKey, desiredProject == projectId { activeStageKey = key; selectedID = "" }
            if let next = res.nextRunResult, let key = res.nextStageKey, desiredProject == projectId {
                activeStageKey = key; selectedID = next.candidateId ?? ""
                if !next.ok { statusMessage = "已批准，下一阶段运行失败：" + (next.error ?? "请查看运行记录") }
            }
            if desiredProject == projectId { await loadProject(id: projectId) }
        } catch {
            self.statusMessage = "提交审核失败：\(error.localizedDescription)"
        }
    }

    public func switchServerAuto(serverId: String) async {
        struct SwitchResp: Decodable { let ok: Bool; let switched: Bool }
        do {
            let res: SwitchResp = try await request("/api/servers/\(serverId)/switch-auto", method: "POST", body: ["startTunnel": true])
            self.statusMessage = res.ok ? "已切换服务器并完成探测与本地转发配置" : "已切换服务器，远端暂不可达，请检查网络或别名"
            await refreshAll()
        } catch {
            self.statusMessage = "切换服务器失败：\(error.localizedDescription)"
        }
    }
}
