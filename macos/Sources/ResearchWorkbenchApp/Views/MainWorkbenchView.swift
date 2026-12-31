import AppKit
import SwiftUI

public enum TopNavigationTab: String, CaseIterable, Identifiable {
    case workbench = "科研工作台"
    case assistant = "对话与 Agent"
    case providers = "模型连接"
    case extensions = "工具与技能"
    case doctor = "运行依赖"
    case profile = "个人科研主页"
    case askAI = "问其他 AI"

    public var id: String { rawValue }

    public var icon: String {
        switch self {
        case .workbench: return "square.grid.2x2"
        case .assistant: return "bubble.left.and.bubble.right"
        case .providers: return "cpu"
        case .extensions: return "puzzlepiece.extension"
        case .doctor: return "stethoscope"
        case .profile: return "person.crop.circle"
        case .askAI: return "sparkles.rectangle.stack"
        }
    }
}

@MainActor
public final class WorkbenchUIState: ObservableObject {
    @Published public var activeTab: TopNavigationTab = .workbench
    @Published var draftResearchPath = "adaptive"
    @Published var startingStage = "05_experiment"
    @Published public var selectedCandidateId: String = ""
    @Published public var toolLabel: String = "Codex + ARIS"
    @Published public var instructionText: String = ""
    @Published public var rationaleText: String = ""
    @Published public var showNewProjectSheet: Bool = false
    @Published public var showAddServerSheet: Bool = false
    @Published public var newProjectTitle: String = ""
    @Published public var newProjectDirection: String = ""
    @Published public var newProjectMode: String = "local"
    @Published public var newServerName: String = ""
    @Published public var newServerAlias: String = ""
    @Published public var newServerPort: String = "18922"
    @Published public var externalAIDraft: String = ""
    @Published public var captureStatus: String = "点击下方按钮主动选择窗口或区域回读；未授予屏幕录制权限时自动支持剪贴板粘贴。"

    public init() {}
}

public struct MainWorkbenchView: View {
    @ObservedObject var client: WorkbenchAPIClient
    @ObservedObject var ui: WorkbenchUIState

    public init(client: WorkbenchAPIClient, ui: WorkbenchUIState) {
        self.client = client
        self.ui = ui
    }

    @AppStorage("workbench.darkAppearance") private var darkAppearance = false
    private var accent:Color { darkAppearance ? Color(red:0.66,green:0.64,blue:1) : Color.indigo }
    private var rail:Color { darkAppearance ? Color(red:0.09,green:0.12,blue:0.14) : Color(red:0.972,green:0.980,blue:0.986) }

    public var body: some View {
        HStack(spacing:0) {
            sidebarNavigation.frame(width:216).background(rail)
            Divider()
            VStack(spacing:0) {
                Group {
                    switch ui.activeTab {
                    case .workbench: workbenchWorkspaceView
                    case .assistant: AssistantDesk(client:client){ui.activeTab = .providers}
                    case .providers: providersView
                    case .extensions: extensionsView
                    case .doctor: doctorView
                    case .askAI: askOtherAIView
                    case .profile: ResearchProfileView(client:client)
                    }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
                if !client.ready || client.statusMessage.contains("失败") || client.statusMessage.contains("未完成") { statusFooterBar }
            }.background(Color(nsColor:.textBackgroundColor))
        }
        .preferredColorScheme(darkAppearance ? .dark : .light)
        .tint(accent)
        .task { await client.refreshAll() }
        .sheet(isPresented:$ui.showNewProjectSheet) { newProjectSheet }
    }

    private var sidebarNavigation: some View {
        VStack(alignment:.leading,spacing:0) {
            HStack(spacing:10) {
                Text("研").font(.system(size:19,weight:.medium,design:.serif)).foregroundStyle(.white)
                    .frame(width:34,height:34).background(Color.indigo,in:RoundedRectangle(cornerRadius:9))
                VStack(alignment:.leading,spacing:3) {
                    Text("研究工作台").font(.headline)
                    HStack(spacing:5) {
                        Circle().fill(client.ready ? Color.green : Color.orange).frame(width:7,height:7)
                        Text(client.ready ? "服务已连接" : "正在连接服务").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
            }.padding(.horizontal,6).padding(.vertical,15)
            ScrollView {
                VStack(alignment:.leading,spacing:2) {
                    HStack {
                        railHeading("科研课题"); Spacer()
                        Button { ui.showNewProjectSheet = true } label: {Image(systemName:"plus").frame(width:21,height:21)}
                            .buttonStyle(.plain).overlay(RoundedRectangle(cornerRadius:6).strokeBorder(.secondary.opacity(0.22)))
                            .accessibilityLabel("新课题").keyboardShortcut("n",modifiers:.command)
                    }.padding(.bottom,7)
                    ForEach(client.projects) { proj in
                        railButton(proj.title,icon:"folder",selected:client.activeProjectDetail?.id == proj.id) {
                            ui.activeTab = .workbench; Task { await client.loadProject(id:proj.id) }
                        }
                    }
                    railHeading("研究流程").padding(.top,13).padding(.bottom,7)
                    railButton("00  技能工具安装与自定义系统提示词",icon:"slider.horizontal.3",selected:ui.activeTab == .extensions){ui.activeTab = .extensions}
                    ForEach(client.workflowStages,id:\.key) { stage in
                        let current = stage.key == (client.activeProjectDetail == nil ? ui.startingStage : client.activeStageKey)
                        Button {
                            ui.activeTab = .workbench
                            if let p = client.activeProjectDetail {
                                client.activeStageKey = stage.key; client.selectedID = ""
                                Task { await client.loadProject(id:p.id) }
                            } else { ui.startingStage = stage.key }
                        } label: {
                            HStack(spacing:11) {
                                Text(String(format:"%02d",stage.order)).font(.system(size:11,design:.monospaced)).foregroundStyle(.secondary)
                                Text(stage.name).font(.system(size:13))
                                Spacer()
                                if client.activeProjectDetail?.stages.first(where:{ $0.id == stage.key })?.status == "approved" {
                                    Image(systemName:"checkmark").foregroundStyle(accent)
                                }
                            }.padding(.horizontal,10).frame(height:28).contentShape(Rectangle())
                            .background(current ? accent.opacity(0.12) : .clear,in:RoundedRectangle(cornerRadius:6))
                        }.buttonStyle(.plain).disabled(client.busy)
                    }
                }
            }
            Divider()
            railHeading("工作空间").padding(.vertical,8)
            VStack(spacing:2) {
                ForEach([TopNavigationTab.workbench,.assistant,.providers,.extensions,.doctor,.profile]) { tab in
                    railButton(tab.rawValue,icon:tab.icon,selected:ui.activeTab == tab) { ui.activeTab = tab }
                }
            }
            Button { darkAppearance.toggle() } label: {
                Label("切换浅色 / 深色",systemImage:"circle.lefthalf.filled")
                    .font(.callout).frame(maxWidth:.infinity).frame(height:35).contentShape(Rectangle())
            }.buttonStyle(.plain).overlay(RoundedRectangle(cornerRadius:7).strokeBorder(.secondary.opacity(0.20))).padding(.vertical,8)
        }.padding(.horizontal,12)
        .contextMenu {
            Button("刷新状态") { Task { await client.refreshAll() } }.keyboardShortcut("r",modifiers:.command)
            Button("外部 AI 工具") { ui.activeTab = .askAI }
        }
    }
    private func railHeading(_ title:String) -> some View {
        Text(title).font(.system(size:11,weight:.medium)).foregroundStyle(.secondary).padding(.leading,8)
    }
    private func railButton(_ title:String,icon:String,selected:Bool,action:@escaping ()->Void) -> some View {
        Button(action:action) {
            HStack(spacing:9) {
                Image(systemName:icon).frame(width:14)
                Text(title).lineLimit(1)
                Spacer()
            }.font(.system(size:13,weight:selected ? .semibold : .regular))
            .padding(.horizontal,10).frame(height:32).contentShape(Rectangle())
            .background(selected ? accent.opacity(0.12) : .clear,in:RoundedRectangle(cornerRadius:6))
        }.buttonStyle(.plain)
    }

    // MARK: - 主工作台（中央成果阅读 + 右侧执行与审核面板）
    private var workbenchWorkspaceView: some View {
        ResearchDesk(client: client, ui: ui)
    }

    private var providersView: some View {
        ScrollView { ModelConnections(client:client) }
    }

    // MARK: - 扩展中心与精选高星 Skill 目录
    private var extensionsView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PreparationView(client:client)
                ExtensionSetup(client:client)
                WorkbenchCard(title: "已安装工具与技能", subtitle: "按用途选择工具，运行记录会保留使用的版本", icon: "puzzlepiece.extension") {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 300), spacing: 10)], spacing: 10) {
                        ForEach(client.extensions) { ext in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(ext.displayName ?? ext.name).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                                    Spacer()
                                    StatusPill(WorkbenchStatusFormatter.label(for:ext.effectiveStatus), tone: StatusPill.tone(for: ext.effectiveStatus))
                                }
                                Text(ext.summary ?? "").fixedSize(horizontal:false,vertical:true)
                                Text("\(ext.kindLabel ?? "扩展") · \(ext.scopeLabel ?? "个人") · v\(ext.pinned_version)")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(.secondary)
                            }
                            .padding(12)
                            .background(Color(nsColor: .windowBackgroundColor))
                            .clipShape(RoundedRectangle(cornerRadius: 9))
                            .overlay(RoundedRectangle(cornerRadius: 9).stroke(Color(nsColor: .separatorColor).opacity(0.5), lineWidth: 1))
                        }
                    }
                }

            }
            .padding(20)
        }
    }

    // MARK: - MathModel 风格启动环境体检页
    private var doctorView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                WorkbenchCard(
                    title: "启动环境体检（仅诊断，不擅自安装）",
                    subtitle: "缺少 LaTeX 等阶段可选组件不会阻塞文献检索与精读",
                    icon: "stethoscope"
                ) {
                    VStack(spacing: 8) {
                        Button("检测全部依赖") { Task { do { client.doctorReport = try await client.request("/api/env/doctor?refresh=1") } catch { client.statusMessage = error.localizedDescription } } }
                        ForEach(client.doctorReport?.items ?? []) { item in
                            HStack(spacing: 12) {
                                Image(systemName: item.status == "ready" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                                    .foregroundStyle(item.status == "ready" ? WorkbenchTheme.success : WorkbenchTheme.warning)
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 8) {
                                        Text(item.name).font(.system(size: 13.5, weight: .semibold))
                                        StatusPill(item.tier == "core" ? "基础依赖" : "阶段可选", tone: .neutral)
                                    }
                                    Text(item.purpose).font(.system(size: 12)).foregroundStyle(.secondary)
                                    Text("路径：\(item.path)  ·  版本：\(item.version)")
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(.tertiary)
                                }
                                Spacer()
                                StatusPill(WorkbenchStatusFormatter.label(for: item.status), tone: StatusPill.tone(for: item.status))
                                Button("检测"){Task{do{
                                    let fresh:EnvCheckItem=try await client.request("/api/env/doctor?item="+item.id)
                                    if let report=client.doctorReport{client.doctorReport=EnvDoctorReport(targetMachine:report.targetMachine,checkedAt:report.checkedAt,overallStatus:report.overallStatus,items:report.items.map{$0.id==fresh.id ? fresh : $0})}
                                }catch{client.statusMessage=error.localizedDescription}}}
                                if item.status != "ready" {
                                    Text(item.fixPlan).textSelection(.enabled)
                                    Button("复制配置命令") {
                                        ScreenCaptureHelper.copyToClipboard(item.fixPlan)
                                        client.statusMessage = "已复制安装/配置指引：\(item.fixPlan)"
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                }
                            }
                            .padding(12)
                            .background(Color(nsColor: .windowBackgroundColor))
                            .clipShape(RoundedRectangle(cornerRadius: 9))
                            .overlay(RoundedRectangle(cornerRadius: 9).stroke(Color(nsColor: .separatorColor).opacity(0.45), lineWidth: 1))
                        }
                    }
                }
            }
            .padding(20)
        }
    }

    // MARK: - 问其他 AI（屏幕选区回读 + 剪贴板降级）
    private var askOtherAIView: some View {
        Group {
            if let p = client.activeProjectDetail {
                Consultation(client:client,project:p,stageKey:client.activeStageKey,candidate:client.selectedID) { text in
                    ui.instructionText = text; ui.activeTab = .workbench
                }.id(p.id + client.activeStageKey)
            } else {
                ContentUnavailableView("先选择一个课题", systemImage:"bubble.left.and.bubble.right", description: Text("问答会保存在对应的阶段和候选版本中。"))
            }
        }
    }

    // MARK: - 底部状态栏与新建课题弹窗
    private var statusFooterBar: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(client.statusMessage.contains("未能连接") ? WorkbenchTheme.warning : WorkbenchTheme.success)
                .frame(width: 7, height: 7)
            Text(client.statusMessage)
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer()
            Text(client.baseURL.host ?? "")
                .font(.system(size: 11))
                .foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(.bar)
    }

    private var newProjectSheet: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Image(systemName: "folder.badge.plus")
                    .font(.title2)
                    .foregroundStyle(WorkbenchTheme.accent)
                Text("新建科研课题")
                    .font(.headline)
            }
            TextField("课题名称", text: $ui.newProjectTitle)
                .textFieldStyle(.roundedBorder)
            TextField("研究方向与核心目标", text: $ui.newProjectDirection)
                .textFieldStyle(.roundedBorder)
            HStack {
                Spacer()
                Button("取消") { ui.showNewProjectSheet = false }
                Button("创建课题") {
                    let t = ui.newProjectTitle.trimmingCharacters(in: .whitespacesAndNewlines)
                    let d = ui.newProjectDirection.trimmingCharacters(in: .whitespacesAndNewlines)
                    ui.showNewProjectSheet = false
                    Task {
                        await client.createProject(
                            title: t.isEmpty ? "新建科研课题" : t,
                            direction: d.isEmpty ? (t.isEmpty ? "通用计算机科学研究" : t) : d,
                            mode: ui.newProjectMode,researchPath:ui.draftResearchPath
                        )
                    }
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(22)
        .frame(width: 460)
    }
}
