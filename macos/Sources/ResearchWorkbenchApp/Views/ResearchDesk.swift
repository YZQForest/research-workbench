import SwiftUI
import UniformTypeIdentifiers
import PDFKit



struct ResearchDesk: View {
    @Environment(\.colorScheme) private var colorScheme
    private var pine: Color {
        colorScheme == .dark ? Color(red:0.66,green:0.64,blue:1) : Color.indigo
    }
    @ObservedObject var client: WorkbenchAPIClient
    @ObservedObject var ui: WorkbenchUIState
    @State private var milestone:ProjectPlan.Step?
    @State private var planProject=""
    @State private var prompt = ""
    @AppStorage("research.model.connection") private var provider = ""
    @AppStorage("research.model.id") private var model = ""
    @State private var adviceDraft=""
    @State private var suggesting=false
    @State private var showSuggestions=false
    @State private var toolsOpen=false
    @State private var recommendations:[AdvisorResult]=[]
    @State private var recommendationNote=""
    @State private var modelPicker = false
    @State private var skill = ""
    @State private var attached: Set<String> = []
    @State private var tab = "工作区"
    @State private var savingPath = false
    @State private var actionID = ""
    @State private var review = false
    @State private var reason = ""
    @State private var showFile = false
    @State private var fileText = ""
    @State private var fileName = ""
    @State private var creating = false
    @State private var pendingFiles: [URL] = []
    @State private var effort = ""
    @State private var mcpChoice: ExtensionItem?
    @State private var mcp: [String:Any]?
    @State private var mcpName = ""
    @State private var script: URL?
    @State private var external = false
    @State private var deskRevision = UUID()
    @State private var consultStage = ""
    @State private var comparison = ""
    @State private var compareTitle = ""
    @State private var showComparison = false
    private var project: ProjectDetail? { client.activeProjectDetail }
    private var stage: StageState? { project?.stages.first { $0.id == client.activeStageKey } }
    private var candidates: [CandidateVersion] { project?.candidates.filter { $0.stage_key == stage?.id } ?? [] }
    private var candidate: CandidateVersion? { candidates.first { $0.id == client.selectedID } }
    private var runs: [WorkspaceRun] { project?.runs?.filter { $0.stage_key == stage?.id } ?? [] }
    private var connection: ProviderProfile? { client.providers.first { $0.id == provider } }
    private var currentKey: String { project == nil ? ui.startingStage : client.activeStageKey }
    private var meta: StageMeta? { client.workflowStages.first { $0.key == currentKey } }
    private var stageExtensions: [ExtensionItem] {
        client.extensions.filter { ($0.supportedStages ?? []).contains(currentKey) && $0.enabled != false && (($0.project_id ?? "").isEmpty || $0.project_id == project?.id) && $0.effectiveStatus != "unavailable" }
    }
    private var skills: [ExtensionItem] { stageExtensions.filter { $0.kind == "skill" && $0.effectiveStatus == "callable" } }
    private var upstream: [StageState] {
        (project?.stages ?? []).filter { $0.stage_order < (meta?.order ?? 1) && !($0.approved_candidate_id ?? "").isEmpty && ($0.stale_reason ?? "").isEmpty && $0.status != "needs_recheck" }
    }
    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing:12) {
                Text(project?.title ?? "研究工作区").font(.headline).lineLimit(1)
                Spacer()
                Button { showBrief() } label: { Text("阶段任务书") }.buttonStyle(.borderless)
                Button { consultStage = currentKey; external = true } label: {
                    Text("问其他 AI").fontWeight(.semibold).padding(.horizontal,5).padding(.vertical,3)
                }.buttonStyle(.borderedProminent).tint(pine).disabled(meta == nil)
            }.padding(.horizontal,24).frame(height:60)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    if project==nil {HStack{Label("课题进展",systemImage:"list.bullet.clipboard").font(.headline);Spacer();Button("新建课题并填写研究目标"){ui.showNewProjectSheet=true}}.padding(14).background(.indigo.opacity(0.07),in:RoundedRectangle(cornerRadius:12))}
                    if let p = project {
                        ResearchProgress(project:p,client:client,provider:provider,model:model) { step in
                            guard !client.busy else {return}
                            milestone=step;planProject=p.id;tab="工作区";client.activeStageKey=step.stage;client.selectedID=""
                            Task{await client.loadProject(id:p.id)}
                        }.id(p.id)
                        if let milestone,planProject==p.id,milestone.stage==currentKey {
                            HStack{VStack(alignment:.leading){Text(milestone.title).bold();Text(milestone.deliverable)};Spacer();Button("移除本次目标"){self.milestone=nil}}.padding(10)
                        }
                        HStack(spacing:4) {
                            ForEach(["工作区","成果","材料","运行","对话"],id:\.self) { name in
                                Button {
                                    tab = name
                                } label: {
                                    Text(name).font(.system(size:13,weight:tab == name ? .semibold : .regular))
                                        .padding(.horizontal,14).padding(.vertical,6)
                                        .foregroundStyle(tab == name ? pine : Color.secondary)
                                        .background(tab == name ? pine.opacity(0.12) : .clear,in:Capsule())
                                }.buttonStyle(.plain).accessibilityAddTraits(tab == name ? .isSelected : [])
                            }
                        }
                    }
                    if tab == "工作区" || project == nil {
                        if let meta {
                            StageWorkspace(client:client,meta:meta,project:project,actionID:$actionID,
                                           path:project?.researchPath ?? ui.draftResearchPath, guideEnabled:guideEnabled, savingPath:savingPath, changePath:changePath, visit:{ key in
                                if let p = project {
                                    client.activeStageKey = key; client.selectedID = ""
                                    Task { await client.loadProject(id:p.id) }
                                } else { ui.startingStage = key }
                            },
                                           adviceDraft:$adviceDraft, canRun:client.ready && !client.busy && !creating && !model.isEmpty,
                                           importPaper:importPaper, controls: AnyView(stageControls)) { action, field, paper, excerpt in
                                send(action:action, field:field, paper:paper, excerpt:excerpt)
                            }.id(deskRevision.uuidString + meta.key)
                            adviceResults
                            if let p = project {
                                VStack(alignment:.leading,spacing:9) {
                                    Label("本步交接输入",systemImage:"arrow.turn.down.right").font(.headline)
                                    if upstream.isEmpty { Text("当前没有可继承的已批准成果。").foregroundStyle(.secondary) }
                                    ForEach(upstream) { item in
                                        Button { inspectInput(p,item) } label: {
                                            Label((item.meta?.name ?? item.id) + " · 已批准 v" + String(item.approved_version_num),systemImage:"doc.text")
                                        }.buttonStyle(.link)
                                    }
                                    ForEach(p.stages.filter { $0.stage_order < (meta.order) && ["awaiting_review","needs_recheck"].contains($0.status) }) { step in
                                        Button((step.meta?.name ?? step.id) + " · " + WorkbenchStatusFormatter.label(for:step.status) + "，查看候选") {
                                            client.activeStageKey = step.id; client.selectedID = ""
                                            Task { await client.loadProject(id:p.id); if client.activeStageKey == step.id { tab = "成果" } }
                                        }.buttonStyle(.link)
                                    }
                                    if ["06_verify","07_synthesize"].contains(currentKey) {
                                        ForEach(p.candidates.filter { c in upstream.contains { $0.approved_candidate_id == c.id } }) { c in
                                            ForEach(Array((c.artifacts ?? []).enumerated()),id:\.offset) { index, artifact in
                                                Button("打开产物 · " + URL(fileURLWithPath:artifact.path).lastPathComponent) { viewArtifact(c,index) }
                                            }
                                        }
                                    }
                                    if currentKey == "09_submission" && !upstream.isEmpty {
                                        Button("保存批准版本快照") { snapshot(p) }
                                    }
                                    if let last = candidates.first {
                                        Divider()
                                        Button("打开本阶段成果 v" + String(last.version_num)) { openCandidate(last) }
                                    }
                                }.padding(.vertical,6)
                            }
                        }
                    } else {
                        switch tab {
                        case "成果":
                            ViewThatFits(in:.horizontal) {
                                HStack(alignment:.top,spacing:18) {
                                    VStack(alignment:.leading,spacing:12) { Text("阶段对话").font(.caption.bold()); conversation }.frame(width:205)
                                    Divider()
                                    VStack(alignment:.leading,spacing:14) { resultView }.frame(minWidth:410,maxWidth:.infinity,alignment:.leading)
                                }
                                VStack(alignment:.leading,spacing:14) { resultView }
                            }
                        case "材料": materialsView
                        case "运行": runList
                        default: conversation
                        }
                    }
                }.frame(maxWidth: 1080, alignment: .leading).padding(.horizontal, 48).padding(.vertical, 30)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            if project != nil && tab == "对话" { composer.frame(maxWidth: 850).padding(.horizontal, 26).padding(.bottom, 18) }
        }
        .background(Color(nsColor: .textBackgroundColor))
        .onChange(of: client.providers.flatMap { p in [p.id + p.status] + (p.models ?? []).map(\.id) }, initial: true) { _, entries in
            guard !entries.isEmpty else { return }
            if !client.providers.contains(where:{ $0.id == provider && $0.available }) {
                provider = client.providers.first { $0.channel_type == "subscription" && $0.available }?.id ?? client.providers.first(where:{ $0.available })?.id ?? ""
            }
            syncModel()
        }
        .onAppear {
            if let first=client.favoriteChoices().first,!client.favorites.contains(provider+"/"+model){provider=first.0;model=first.1.id;effort=""}
            if !ui.instructionText.isEmpty { prompt = ui.instructionText; ui.instructionText = "" } }
        .onChange(of:currentKey) { _, _ in showSuggestions=false;tab = "工作区"; actionID = ""; skill = ""; review = false; reason = ""; attached.removeAll(); mcp = nil; script = nil; mcpName = ""; prompt = "" }
        .onChange(of: provider) { _, _ in syncModel() }
        .onChange(of: project?.id) { old, _ in if !(old == nil && external) { deskRevision = UUID() }; attached.removeAll(); script = nil; mcp = nil; review = false; reason = ""; tab = "工作区"; skill = ""; if !creating { prompt = "" } }
        .sheet(item:$mcpChoice) { item in
            MCPChooser(client:client,item:item) { name, call in mcpName = name; mcp = call; script = nil }
        }
        .sheet(isPresented: $showComparison) {
            VStack(alignment:.leading) {
                HStack { Text(compareTitle).font(.title2.bold()); Spacer(); Button("关闭") { showComparison = false } }
                HSplitView {
                    ScrollView { ResultDocument(text:comparison).frame(maxWidth:.infinity,alignment:.leading).padding() }
                    ScrollView { ResultDocument(text:fileText).frame(maxWidth:.infinity,alignment:.leading).padding() }
                }
            }.padding().frame(minWidth:760,minHeight:500)
        }
        .sheet(isPresented: $external) {
            Consultation(client: client, project: project, stageKey: consultStage, candidate: candidate?.id ?? "", researchPath:ui.draftResearchPath) { text in
                external = false; if !text.isEmpty { prompt = [prompt,text].filter { !$0.isEmpty }.joined(separator:"\n\n"); tab = "对话" }
            }.frame(minWidth: 570, minHeight: 450)
        }
        .sheet(isPresented: $showFile) {
            VStack(alignment: .leading) {
                HStack { Text(fileName).font(.title3.bold()); Spacer(); Button("关闭") { showFile = false } }
                Divider()
                ScrollView { Text(fileText).font(.body.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
            }.padding(22).frame(minWidth: 600, minHeight: 420)
        }
    }

    private func showBrief() {
        guard let book = client.promptBook, let step = book.stages[currentKey] else { return }
        fileName = (stage?.meta?.name ?? "") + " · 阶段任务书"
        fileText = [step.goal,step.procedure,"交付", (stage?.meta?.deliverables ?? []).joined(separator:"\n"), "核查",step.verification,step.pauseCondition,"全局科研指令 · " + book.version,book.global.content].joined(separator:"\n\n")
        showFile = true
    }
    private func effortName(_ value:String) -> String {
        ["":"默认推理","low":"快速","medium":"标准","high":"深入","xhigh":"更深入","max":"最高","ultra":"超高"][value] ?? value
    }
    private func syncModel() { if connection?.models?.contains(where: { $0.id == model }) != true { model = connection?.models?.first?.id ?? "" } }
    @ViewBuilder private var conversation: some View {
        if runs.isEmpty {
            Label("本阶段要解决的问题", systemImage: "scope").font(.headline)
            Text(stage?.meta?.reviewCheckpoint ?? "").font(.title3).lineSpacing(5)
            ForEach(stage?.meta?.deliverables ?? [], id: \.self) { item in
                Label(item, systemImage: "doc.text").foregroundStyle(.secondary)
            }
        } else {
            ForEach(Array(runs.reversed())) { run in
                if let input = run.instruction, !input.isEmpty {
                    Text(input).padding(12).background(pine.opacity(0.09), in: RoundedRectangle(cornerRadius: 14)).frame(maxWidth: .infinity, alignment: .trailing)
                }
                if let c = candidates.first(where: { $0.run_id == run.id }) {
                    VStack(alignment: .leading, spacing: 10) {
                        Label("研究助手", systemImage: "waveform.path.ecg").font(.headline).foregroundStyle(pine)
                        Text(c.summary).textSelection(.enabled)
                        Button("阅读成果 v" + String(c.version_num)) { openCandidate(c) }
                    }
                } else { Text(run.error_message?.isEmpty == false ? run.error_message! : WorkbenchStatusFormatter.label(for:run.status)).foregroundStyle(.secondary) }
            }
        }
    }

    private func openCandidate(_ c: CandidateVersion) {
        guard let p = project else { return }
        tab = "成果"; review = false; reason = ""
        Task { await client.loadCandidateContent(projectId: p.id, candidateId: c.id) }
    }
    @ViewBuilder private var resultView: some View {
        if let c = candidate {
            HStack {
                Menu("候选 v" + String(c.version_num)) { ForEach(candidates) { v in Button("v" + String(v.version_num)) { openCandidate(v) } } }
                Spacer()
                if candidates.count > 1 {
                    Menu("比较版本") {
                        ForEach(candidates.filter { $0.id != c.id }) { other in
                            Button("与 v" + String(other.version_num) + " 对照") { compare(other, with:c) }
                        }
                    }
                }
                Button(c.is_approved ? "查看批准操作" : "审核这份成果") { review.toggle() }.disabled(!client.previewReady || client.busy)
            }
            if review {
                TextField("采纳理由或下一步约束", text: $reason).textFieldStyle(.roundedBorder)
                HStack {
                    Button("仅通过 v" + String(c.version_num)) { approve(c, "approve_only") }
                    Button(["01_topic","02_lit_search"].contains(currentKey) ? "通过并配置下一步" : "通过并开始下一步") { approve(c, "approve_and_next") }
                }.disabled(client.busy || !client.previewReady)
            }
            if client.previewReady {
                let raw = client.activeCandidateMarkdown
                let body = raw.components(separatedBy: "## 候选成果正文\n").last?.components(separatedBy: "\n## 产物清单").first ?? raw
                ResultDocument(text: body)
                ForEach(Array((c.artifacts ?? []).enumerated()), id: \.offset) { index, artifact in
                    Button { viewArtifact(c, index) } label: { Label(artifact.path, systemImage: "doc.text") }
                }
                Button("查看完整交接文件") { fileName = c.title; fileText = raw; showFile = true }
            } else { Text(client.activeCandidateMarkdown).foregroundStyle(.secondary) }
        } else { Text("运行本阶段后，候选成果会出现在这里。").foregroundStyle(.secondary) }
    }
    private func compare(_ other: CandidateVersion, with current: CandidateVersion) {
        guard let p = project else { return }
        let original = client.activeCandidateMarkdown
        Task { do {
            struct Doc: Decodable { let markdown: String }
            let d: Doc = try await client.request("/api/projects/" + p.id + "/candidate-content?candidateId=" + other.id)
            func body(_ md: String) -> String { md.components(separatedBy:"## 候选成果正文\n").last?.components(separatedBy:"\n## 产物清单").first ?? md }
            comparison = body(d.markdown); fileText = body(original)
            compareTitle = "v" + String(other.version_num) + "  /  v" + String(current.version_num); showComparison = true
        } catch { client.statusMessage = error.localizedDescription } }
    }
    private func viewArtifact(_ c: CandidateVersion, _ index: Int) {
        guard let p = project else { return }
        Task { do {
            struct Output: Decodable { let name: String; let content: String }
            let out: Output = try await client.request("/api/projects/" + p.id + "/candidates/" + c.id + "/artifacts/" + String(index))
            fileName = out.name; fileText = out.content; showFile = true
        } catch { client.statusMessage = error.localizedDescription } }
    }
    private func approve(_ c: CandidateVersion, _ action: String) {
        guard let p = project else { return }
        Task { await client.approveCandidate(projectId: p.id, stageKey: c.stage_key, candidateId: c.id, action: action, rationale: reason, nextProvider: provider, nextModel: model); review = false }
    }
    @ViewBuilder private var runList: some View {
        if runs.isEmpty { Text("本阶段还没有运行记录。").foregroundStyle(.secondary) }
        ForEach(runs) { r in
            VStack(alignment: .leading, spacing: 6) {
                Text((r.model_id ?? "") + " · " + WorkbenchStatusFormatter.label(for:r.status)).font(.headline)
                if let action = r.envSnapshot?.practiceAction,
                   let method = meta?.desk?.actions.first(where:{ $0.id == action }) {
                    let name = meta?.desk?.paths?.first { $0.id == r.envSnapshot?.researchPath }?.name ?? "科研方法推荐流"
                    Text(name + " · " + method.title).font(.callout).foregroundStyle(.secondary)
                }
                Text(r.id + "   " + String((r.git_commit ?? "").prefix(8))).font(.caption.monospaced()).textSelection(.enabled)
                HStack {
                    Button("查看日志") {
                        guard let p = project else { return }
                        Task { do {
                            struct Log: Decodable { let content: String }
                            let log: Log = try await client.request("/api/projects/" + p.id + "/runs/" + r.id + "/log")
                            fileName = "运行日志"; fileText = log.content; showFile = true
                        } catch { client.statusMessage = error.localizedDescription } }
                    }
                    if r.status == "running" { Button("停止运行") { cancel(r) } }
                }
                if let error = r.error_message, !error.isEmpty { Text(error).foregroundStyle(.secondary) }
            }
        }
    }
    @ViewBuilder private var materialsView: some View {
        Button { importFile() } label: { Label("导入文本材料", systemImage: "plus") }
        Text("支持可提取文字的 PDF、Markdown、CSV、JSON 和源代码。勾选的材料将随下一条指令发送。").foregroundStyle(.secondary)
        ForEach(project?.materials ?? []) { file in
            HStack {
                Toggle(file.name, isOn: Binding(get: { attached.contains(file.id) }, set: { if $0 { attached.insert(file.id) } else { attached.remove(file.id) } }))
                Spacer()
                Button("预览") {
                    guard let p = project else { return }
                    Task { do {
                        let m: Material = try await client.request("/api/projects/" + p.id + "/materials/" + file.id)
                        fileText = m.content ?? ""; fileName = file.name; showFile = true
                    } catch { client.statusMessage = error.localizedDescription } }
                }
            }
        }
    }
    private func importFile() {
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = true; panel.canChooseDirectories = false
        guard panel.runModal() == .OK else { return }
        if let p = project { Task { _ = await importURLs(panel.urls, projectID: p.id) } }
        else { pendingFiles.append(contentsOf: panel.urls.filter { !pendingFiles.contains($0) }) }
    }
    private func importURLs(_ urls: [URL], projectID: String) async -> Bool {
        for url in urls {
            do {
                let content: String
                if url.pathExtension.lowercased() == "pdf" {
                    guard let pdf = PDFDocument(url: url) else { throw CocoaError(.fileReadCorruptFile) }
                    let pages = (0..<pdf.pageCount).compactMap { i -> String? in
                        guard let t = pdf.page(at: i)?.string, !t.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return nil }
                        return "〔第 " + String(i+1) + " 页〕\n" + t
                    }
                    guard !pages.isEmpty else { throw NSError(domain:"PDF",code:1,userInfo:[NSLocalizedDescriptionKey:"未识别到文字，请先进行 OCR"]) }
                    content = pages.joined(separator:"\n\n")
                } else {
                    guard (try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) <= 720000 else { throw CocoaError(.fileReadTooLarge) }
                    content = try String(contentsOf: url, encoding: .utf8)
                }
                let m: Material = try await client.request("/api/projects/" + projectID + "/materials", method: "POST", body: ["name":url.lastPathComponent,"content":content])
                if project?.id == projectID { attached.insert(m.id) }
                pendingFiles.removeAll { $0 == url }
            } catch { client.statusMessage = url.lastPathComponent + " · " + error.localizedDescription; await client.loadProject(id: projectID); return false }
        }
        if project?.id == projectID { await client.loadProject(id: projectID) }
        return true
    }
    private func cancel(_ run: WorkspaceRun) {
        guard let p = project else { return }
        Task {
            do { struct Reply: Decodable { let ok: Bool }
                let _: Reply = try await client.request("/api/projects/" + p.id + "/runs/" + run.id + "/cancel", method:"POST")
                client.statusMessage = "已请求停止运行"
            } catch { client.statusMessage = error.localizedDescription }
        }
    }
    private var toolMenu: some View {
        Button(skill.isEmpty ? "附加工具" : (skills.first{$0.id==skill}?.displayName ?? "附加工具")){toolsOpen.toggle()}
        .popover(isPresented:$toolsOpen){ScrollView{VStack(alignment:.leading,spacing:12){
            Text("可选技能与工具").font(.title2.bold())
            ForEach(stageExtensions.filter{$0.kind=="mcp" || $0.kind=="skill"}){item in Button{toolsOpen=false;if item.kind=="mcp"{mcpChoice=item}else{skill=item.id;mcp=nil;script=nil}} label:{VStack(alignment:.leading){Text(item.displayName ?? item.name).bold();Text(item.summary ?? "").foregroundStyle(.secondary)}}}
            if ["05_experiment","06_verify","07_synthesize"].contains(currentKey){Button("选择 Python 脚本 · 本地运行并读取评估指标"){let panel=NSOpenPanel();panel.allowedContentTypes=[UTType(filenameExtension:"py") ?? .plainText];if panel.runModal() == .OK{script=panel.url;skill="";mcp=nil};toolsOpen=false}}
            Button("清除附加工具"){skill="";script=nil;mcp=nil;toolsOpen=false}
        }.buttonStyle(.plain).padding(18)}.frame(width:400,height:430)}
    }
    private var stageControls:some View {
        HStack(spacing:6) {
            Menu {
                ForEach(client.providers.filter(\.available)) { entry in
                    Button(entry.name) {
                        provider = entry.id; model = entry.models?.first?.id ?? ""; effort = ""
                    }
                }
                Divider()
                Button("管理模型连接…") { ui.activeTab = .providers }
            } label: {
                Text(connection?.name ?? "选择连接")
                    .lineLimit(1)
            }.fixedSize()
            modelControls
            toolMenu
        }.controlSize(.regular)
    }
    @ViewBuilder private var modelControls: some View {
                Button { modelPicker.toggle() } label: {
                    Label(connection?.models?.first { $0.id == model }?.name ?? "选择模型",systemImage:"cpu")
                }.popover(isPresented:$modelPicker) {
                    ModelList(favorites:client.favorites,providers:client.providers,selectedProvider:provider,selectedModel:model) { p,m in
                        provider = p; model = m; effort = ""; modelPicker = false
                    } settings: { modelPicker = false; ui.activeTab = .providers }
                }
                Button(suggesting ? "评分中…" : "推荐"){requestAdvice()}.disabled(suggesting)
                if connection?.channel_type == "subscription" {
                    Menu(effortName(effort)) {
                        ForEach([""] + (connection?.models?.first { $0.id == model }?.efforts ?? ["low","medium","high"]), id: \.self) { e in Button(effortName(e)) { effort = e } }
                    }
                }
    }
    @ViewBuilder private var adviceResults:some View { if showSuggestions{VStack(alignment:.leading,spacing:8){if suggesting{ProgressView()};if !recommendationNote.isEmpty{Text(recommendationNote)};ForEach(recommendations){r in Button{provider=r.provider;model=r.model;effort="";showSuggestions=false} label:{VStack(alignment:.leading){Text((client.providers.first{$0.id==r.provider}?.name ?? r.provider)+" · "+r.model+" · "+String(r.score)+" 分").bold();Text(r.reason)}}}}} }
    private func requestAdvice(){showSuggestions=true;suggesting=true;recommendations=[];recommendationNote=""
                    let stage=currentKey, topicID=project?.id, action=actionID
                    Task{defer{suggesting=false};do{struct Reply:Decodable{let rows:[AdvisorResult]}
                        let result:Reply=try await client.request("/api/recommend",method:"POST",body:["stage":stage,"action":action,"task":String((tab == "对话" ? prompt : adviceDraft).prefix(8000)),"topic":project?.title ?? "","approvedStages":upstream.count,"materials":attached.count])
                        guard currentKey==stage && project?.id==topicID && actionID==action else {showSuggestions=false;return};recommendations=result.rows;if result.rows.isEmpty{recommendationNote="当前没有可用候选"}
                    }catch{recommendationNote=error.localizedDescription}}
    }
    private var composer: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let script {
                Text("发送时将执行 " + script.lastPathComponent + "，并把标准输出交给所选模型。").font(.caption).foregroundStyle(.secondary)
            }
            if project == nil {
                HStack { Label(client.workflowStages.first { $0.key == ui.startingStage }?.name ?? "选题",systemImage:"folder"); Spacer() }.font(.callout).foregroundStyle(.secondary).buttonStyle(.plain)
                Divider()
            }
            TextField(project == nil ? "输入研究问题或任务…" : "给研究助手一条指令…", text: $prompt, axis: .vertical)
                .lineLimit(2...6).textFieldStyle(.plain).font(.system(size: 16)).disabled(client.busy)
            HStack {
                if !pendingFiles.isEmpty {
                    Menu("待引用 " + String(pendingFiles.count)) {
                        ForEach(pendingFiles, id: \.self) { url in Button("移除 " + url.lastPathComponent) { pendingFiles.removeAll { $0 == url } } }
                    }
                }
                Group {
                    Button { importFile() } label: { Image(systemName: "paperclip") }.accessibilityLabel("添加研究材料").help("添加研究材料")
                    if !attached.isEmpty { Button("材料 " + String(attached.count)) { tab = "材料" } }
                }
                toolMenu
                Spacer()
                modelControls
                if let run = runs.first(where: { $0.status == "running" }) { Button("停止") { cancel(run) } }
                if client.busy || creating { ProgressView().controlSize(.small); Text("处理中").font(.caption) }
                Button { send() } label: { Image(systemName: "arrow.up.circle.fill").font(.system(size: 27)).foregroundStyle(pine) }
                    .accessibilityLabel("发送指令").keyboardShortcut(.return, modifiers: .command).disabled(client.busy || creating || !client.ready || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.isEmpty)
            }.buttonStyle(.borderless)
            adviceResults
        }.padding(17).background(Color(nsColor:.controlBackgroundColor), in: RoundedRectangle(cornerRadius: 15))
        .overlay(RoundedRectangle(cornerRadius: 15).strokeBorder(Color.secondary.opacity(0.25)))
    }
    private func snapshot(_ p:ProjectDetail) {
        Task { do {
            struct Snapshot:Decodable { let manifestPath:String }
            let res:Snapshot = try await client.request("/api/projects/" + p.id + "/snapshot",method:"POST",body:["label":"submission-" + UUID().uuidString])
            fileName = "投稿快照"; fileText = "已保存至 " + res.manifestPath; showFile = true
        } catch { client.statusMessage = "保存快照失败：" + error.localizedDescription } }
    }
    private func inspectInput(_ p: ProjectDetail, _ stage: StageState) {
        guard let id = stage.approved_candidate_id else { return }
        Task { do {
            struct Doc: Decodable { let markdown:String }
            let doc:Doc = try await client.request("/api/projects/" + p.id + "/candidate-content?candidateId=" + id)
            fileName = (stage.meta?.name ?? stage.id) + " · v" + String(stage.approved_version_num)
            fileText = doc.markdown; showFile = true
        } catch { client.statusMessage = "读取失败：" + error.localizedDescription } }
    }
    private func importPaper() {
        let panel = NSOpenPanel()
        guard panel.runModal() == .OK, let url = panel.url else { return }
        let key = currentKey
        Task {
            if project == nil {
                await client.createProject(title:url.deletingPathExtension().lastPathComponent,direction:"文献研读",mode:"local",provider:provider,model:model,startingStage:currentKey,researchPath:ui.draftResearchPath)
                client.activeStageKey = key
            }
            if let p = project { _ = await importURLs([url], projectID:p.id) }
        }
    }
    private var guideEnabled:Bool { skills.contains { $0.id == "ext_skill_research-pathways" } }
    private func changePath(_ next:String) {
        guard !savingPath, !client.busy else { return }
        guard let id = project?.id else { ui.draftResearchPath = next; actionID = ""; return }
        savingPath = true
        Task { defer { savingPath = false }
            do {
                struct Reply:Decodable { let ok:Bool }
                let _:Reply = try await client.request("/api/projects/" + id + "/research-path",method:"PUT",body:["path":next])
                if project?.id == id { actionID = ""; await client.loadProject(id:id) }
            } catch { client.statusMessage = "更换研究路径失败：" + error.localizedDescription }
        }
    }
    private func send(action:StageAction? = nil, field:String = "", paper:String = "", excerpt:String = "") {
        let text = (action == nil ? prompt : field).trimmingCharacters(in:.whitespacesAndNewlines)
        let base = text.isEmpty ? (action?.title ?? "") : text
        let target = milestone.flatMap{ $0.stage==currentKey && planProject==project?.id ? $0 : nil }
        let input = [target.map{$0.title+"\n交付要求："+$0.deliverable},base].compactMap{$0}.joined(separator:"\n")
        guard !creating && !client.busy && !input.isEmpty else { return }
        let guided = action?.practice != nil && guideEnabled
        let selectedSkill = skill, selectedScript = script, selectedMCP = mcp
        let label = action?.title ?? (script?.lastPathComponent ?? skills.first { $0.id == skill }?.displayName ?? "模型")
        creating = true
        Task {
            defer { creating = false }
            if project == nil {
                let start = ui.startingStage
                await client.createProject(title:String(input.prefix(40)),direction:input,mode:"local",provider:provider,model:model,startingStage:start,researchPath:ui.draftResearchPath)
                client.activeStageKey = start
            }
            guard let p = project else { return }
            if !pendingFiles.isEmpty { guard await importURLs(pendingFiles, projectID: p.id) else { return } }
            let success = await client.runStage(projectId: p.id, stageKey: client.activeStageKey, providerId: provider, toolLabel: label, instruction: input, model: model, skill: selectedSkill, materials: action?.input == "paper" ? [paper] : Array(attached), effort: connection?.channel_type == "subscription" ? effort : "", script:selectedScript, mcp:selectedMCP, action:action?.id ?? "", excerpt:excerpt,guided:guided)
            if success && project?.id == p.id { prompt = ""; script = nil; mcp = nil; mcpName = ""; tab = "成果" }
        }
    }
}
