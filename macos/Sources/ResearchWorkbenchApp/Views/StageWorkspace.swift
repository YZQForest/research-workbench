import SwiftUI
import UniformTypeIdentifiers

struct ResearchProgress: View {
    let project: ProjectDetail
    @ObservedObject var client:WorkbenchAPIClient
    let provider,model:String
    let navigate:(ProjectPlan.Step)->Void
    @State private var expanded=true
    @State private var working=false
    @State private var error=""
    var body:some View {
        DisclosureGroup(isExpanded:$expanded) {
            VStack(alignment:.leading,spacing:10) {
                Text(project.plan?.assessment ?? project.direction).textSelection(.enabled)
                if let recent=project.candidates.max(by:{$0.created_at<$1.created_at}) {
                    Label((recent.is_approved ? "已批准成果 · " : "最近候选 · ")+recent.title,systemImage:"doc.text")
                    if !recent.summary.isEmpty{Text(recent.summary).lineLimit(3).font(.callout).foregroundStyle(.secondary)}
                }
                if let plan=project.plan {
                    if plan.stale==true {Label("材料或成果已变化，可以重新分析",systemImage:"arrow.clockwise").foregroundStyle(.orange)}
                    ForEach(Array(plan.steps.enumerated()),id:\.offset){index,step in
                        Button {navigate(step)} label:{
                            HStack(alignment:.top){Text(String(index+1)).monospacedDigit().foregroundStyle(.indigo)
                                VStack(alignment:.leading){Text(step.title).bold();Text(step.deliverable).foregroundStyle(.secondary)}
                                Spacer();Image(systemName:"arrow.up.right")
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
                HStack{Button(working ? "正在分析…" : project.plan==nil ? "分析课题并规划下一步" : "重新分析"){analyze()}.disabled(working || model.isEmpty)
                    Text(model.isEmpty ? "请先选择模型" : model).font(.caption).foregroundStyle(.secondary)}
                if !error.isEmpty {Text(error).foregroundStyle(.orange)}
            }.padding(.top,8)
        } label:{HStack{Label("课题进展",systemImage:"list.bullet.clipboard").font(.headline);Text(project.title).lineLimit(1);Spacer();Text("材料 "+String(project.materials?.count ?? 0)+" · 已批准成果 "+String(project.stages.filter{$0.status=="approved"}.count)).font(.caption)}}
        .padding(14).background(.indigo.opacity(0.07),in:RoundedRectangle(cornerRadius:12))
    }
    func analyze(){let id=project.id;working=true;error=""
        Task{defer{working=false};do{let _:ProjectPlan=try await client.request("/api/projects/"+id+"/plan",method:"POST",body:["provider":provider,"model":model])
            if client.activeProjectDetail?.id==id{await client.loadProject(id:id)}
        }catch{self.error=error.localizedDescription}}
    }
}

struct StageWorkspace: View {
    @Environment(\.colorScheme) private var colorScheme
    private var ink: Color { colorScheme == .dark ? Color(red:0.66,green:0.64,blue:1) : Color.indigo }
    private var line:Color { colorScheme == .dark ? .white.opacity(0.17) : Color(red:0.87,green:0.90,blue:0.94) }
    private var inset:Color { colorScheme == .dark ? Color(nsColor:.controlBackgroundColor) : Color(red:0.972,green:0.980,blue:0.986) }
    @ObservedObject var client: WorkbenchAPIClient
    let meta: StageMeta
    let project: ProjectDetail?
    @Binding var actionID: String
    let path:String
    let guideEnabled:Bool
    let savingPath:Bool
    let changePath:(String)->Void
    let visit:(String)->Void
    @Binding var adviceDraft: String
    let canRun: Bool
    let importPaper: () -> Void
    let controls: AnyView
    @State private var optionsOpen = false
    let run: (StageAction,String,String,String) -> Void
    @State private var layoutWidth: CGFloat = 0
    @State private var textDrafts: [String:String] = [:]
    private var fieldKey: String { action?.input == "bibliography" ? "bibliography" : "input" }
    private var field: String {
        get { textDrafts[fieldKey] ?? "" }
        nonmutating set { textDrafts[fieldKey] = newValue }
    }
    private var fieldBinding:Binding<String> { Binding(get:{field},set:{field = $0}) }
    @State private var rows: [String:[[String]]] = [:]
    @State private var parameters: [String:String] = [:]
    @State private var paperID = ""
    @State private var sections: [String] = []
    @State private var section = 0
    @State private var wholePaper = true
    @State private var readerMessage = ""
    private var suggestion:RouteRecommendation? {
        project?.stages.first { $0.id == meta.key }?.recommendation ?? meta.desk?.defaults?[path]
    }
    private var action: StageAction? { meta.desk?.actions.first(where:{ $0.id == actionID }) ?? meta.desk?.actions.first(where:{ guideEnabled && $0.id == suggestion?.action }) ?? meta.desk?.actions.first }
    private var papers: [Material] { (project?.materials ?? []).filter { !["bib","ris"].contains(URL(fileURLWithPath:$0.name).pathExtension.lowercased()) } }
    private var sourceNeeded: Bool { action?.input == "paper" }
    private var requiresText: Bool { ["query","bibliography"].contains(action?.input ?? "") || (project == nil && !sourceNeeded) }
    var body: some View {
        if let desk = meta.desk, let action {
            VStack(alignment:.leading,spacing:22) {
                VStack(alignment:.leading,spacing:6) {
                    Text(desk.title).font(.system(size:32,weight:.bold))
                }
                if !sourceNeeded && layoutWidth >= 610 {
                    HStack(alignment:.top,spacing:26) {
                        taskChoices(desk,action).frame(width:max(170,min(278,(layoutWidth-26)*0.304)),alignment:.topLeading)
                        VStack(alignment:.leading,spacing:12) { actions(desk,action) }.frame(maxWidth:.infinity,alignment:.leading)
                    }
                } else if sourceNeeded && layoutWidth >= 660 {
                    HStack(alignment:.top,spacing:20) {
                        taskChoices(desk,action).frame(width:200)
                        Divider()
                        VStack(alignment:.leading,spacing:12){reader; actions(desk,action)}.frame(maxWidth:.infinity,alignment:.leading)
                    }
                } else {
                    if sourceNeeded { reader }
                    taskChoices(desk,action)
                    actions(desk,action)
                }

                if !canRun && !client.busy && client.ready && client.providers.filter(\.available).isEmpty {
                    Text("请先连接模型，再执行这条路线。").foregroundStyle(.secondary).font(.caption)
                } else if sourceNeeded && sections.isEmpty {
                    Text("执行前请先导入并选择论文原文。").foregroundStyle(.secondary).font(.caption)
                } else if requiresText && structuredInput.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
                    Text("执行前请填写本次研究输入。").foregroundStyle(.secondary).font(.caption)
                }
                Divider()
                ViewThatFits(in:.horizontal) {
                    HStack(spacing:10) { controls.fixedSize(); Spacer(minLength:4); execute(action) }
                    VStack(alignment:.leading,spacing:12) { controls; HStack { Spacer(); execute(action) } }
                }
            }.padding(.vertical,6)
            .onGeometryChange(for:CGFloat.self) { $0.size.width } action: { layoutWidth = $0 }
            .onChange(of:papers.map(\.id),initial:true) { _, ids in if !ids.contains(paperID) { paperID = ids.last ?? "" } }
            .onChange(of:structuredInput,initial:true){_, input in adviceDraft=input}
            .task(id:paperID) { await loadPaper() }
        }
    }
    @ViewBuilder private func actions(_ desk:DeskDefinition,_ action:StageAction) -> some View {
                Text(action.input == "bibliography" ? "书目数据" : action.input == "query" ? "检索关键词" : desk.fieldLabel ?? "研究内容").font(.headline)
                if action.input == "bibliography" {
                    HStack { Text("BibTeX / RIS").font(.headline); Spacer()
                        Button("打开书目文件…") {
                            let panel = NSOpenPanel()
                            if panel.runModal() == .OK, let url = panel.url {
                                do { field = try String(contentsOf:url,encoding:.utf8) } catch { readerMessage = error.localizedDescription }
                            }
                        }
                    }
                    TextEditor(text:fieldBinding).font(.body.monospaced()).frame(minHeight:75,maxHeight:120)
                } else {
                    TextField(desk.placeholder,text:fieldBinding,axis:.vertical).textFieldStyle(.plain).lineLimit(2...5).padding(12).frame(minHeight:59,alignment:.topLeading).background(inset,in:RoundedRectangle(cornerRadius:8)).overlay(RoundedRectangle(cornerRadius:8).strokeBorder(line))
                }
                if let sheet = action.worksheet, sheet.count > 1 { worksheet(action.id,sheet) }
                if let fields = desk.fields, !fields.isEmpty {
                    DisclosureGroup(isExpanded:$optionsOpen) {
                    ForEach(fields,id:\.self) { label in
                        HStack {
                            Text(label).font(.callout).foregroundStyle(.secondary).frame(width:105,alignment:.leading)
                            TextField(label,text:Binding(get:{ parameters[label] ?? "" },set:{ parameters[label] = $0 })).textFieldStyle(.roundedBorder)
                        }
                    }
                    }
                    label: { Text(fields.joined(separator:"、")).font(.callout).foregroundStyle(.secondary) }
                }
                if !readerMessage.isEmpty { Text(readerMessage).font(.caption).foregroundStyle(.secondary) }
                if sourceNeeded && !sections.isEmpty {
                    Toggle("分析整篇",isOn:$wholePaper).toggleStyle(.switch).controlSize(.small).fixedSize()
                }
    }
    private func execute(_ action:StageAction) -> some View {
                    Button { run(action,structuredInput,paperID, sourceNeeded && !wholePaper && sections.indices.contains(section) ? sections[section] : "") } label: {
                        Text(guideEnabled ? (action.id == suggestion?.action ? "执行推荐 · " : "执行所选 · ") + action.title : action.title).fontWeight(.semibold).padding(.horizontal,6).padding(.vertical,4)
                    }.buttonStyle(.borderedProminent).tint(ink)
                    .accessibilityLabel("执行" + action.title)
                    .disabled(savingPath || !canRun || (requiresText && structuredInput.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) || (sourceNeeded && sections.isEmpty))
    }
    private func taskChoices(_ desk:DeskDefinition,_ selected:StageAction) -> some View {
        VStack(spacing:7) {
            VStack(alignment:.leading,spacing:7){
                DisclosureGroup("本步记录"){
                let runs=(project?.runs ?? []).filter{$0.stage_key==meta.key}
                if runs.isEmpty {Text("尚无运行").foregroundStyle(.secondary)}
                ForEach(runs.prefix(4)){run in
                    Text(run.instruction?.isEmpty==false ? run.instruction! : run.model_id ?? "模型运行").lineLimit(2)
                    Text(WorkbenchStatusFormatter.label(for:run.status)).font(.caption)
                    ForEach((project?.candidates ?? []).filter{$0.run_id==run.id}){c in Text("输出 v"+String(c.version_num)+" · "+c.title).font(.callout);ForEach(c.artifacts ?? [],id:\.path){a in Text(URL(fileURLWithPath:a.path).lastPathComponent).font(.caption)}}
                }
                }
            }.frame(maxWidth:.infinity,alignment:.leading).padding(12).background(.indigo.opacity(0.07),in:RoundedRectangle(cornerRadius:8))
            VStack(alignment:.leading,spacing:8){
                Text("当前任务").font(.caption).foregroundStyle(.secondary)
                Text(selected.title).font(.headline)
                Text(selected.outcome ?? selected.instruction)
                if selected.id==suggestion?.action,let suggestion{Text(suggestion.reason).font(.callout).foregroundStyle(.secondary)}
                Menu("更换任务"){ForEach(desk.actions){mode in Button(mode.title){actionID=mode.id}}}
                if guideEnabled,let routes=desk.paths {
                    DisclosureGroup("调整研究路径"){Picker("路径",selection:Binding(get:{path},set:changePath)){ForEach(routes){Text($0.name).tag($0.id)}}.labelsHidden().disabled(savingPath || client.busy)}
                }
            }.frame(maxWidth:.infinity,alignment:.leading).padding(12).background(.indigo.opacity(0.06),in:RoundedRectangle(cornerRadius:8))

        }
    }
    private func worksheet(_ id:String,_ sheet:[String]) -> some View {
        let labels = Array(sheet.dropFirst())
        let empty = Array(repeating:"",count:labels.count)
        let initial = id == "protocol" ? [empty,empty] : [empty]
        let records = rows[id] ?? initial
        return VStack(alignment:.leading,spacing:8) {
            HStack {
                Text(sheet[0]).font(.headline)
                Spacer()
                Button { rows[id,default:initial].append(empty) } label: {
                    Label("添加一行",systemImage:"plus")
                }.buttonStyle(.borderless).foregroundStyle(ink)
            }
            Grid(alignment:.leading,horizontalSpacing:8,verticalSpacing:6) {
                GridRow {
                    ForEach(labels,id:\.self) { label in Text(label).font(.caption).foregroundStyle(.secondary) }
                    Color.clear.frame(width:17,height:1)
                }
                ForEach(records.indices,id:\.self) { row in
                    GridRow {
                        ForEach(labels.indices,id:\.self) { column in
                            TextField(labels[column],text:Binding(get:{
                                let current = rows[id] ?? initial
                                return current.indices.contains(row) ? current[row][column] : ""
                            },set:{ value in
                                if rows[id] == nil { rows[id] = initial }
                                if rows[id]?.indices.contains(row) == true { rows[id]?[row][column] = value }
                            }),axis:.vertical).lineLimit(1...4).textFieldStyle(.plain).padding(7).frame(maxWidth:.infinity,alignment:.leading)
                            .background(inset,in:RoundedRectangle(cornerRadius:5)).overlay(RoundedRectangle(cornerRadius:5).strokeBorder(line)).accessibilityLabel(labels[column])
                        }
                        Button {
                            if rows[id] == nil { rows[id] = initial }
                            rows[id]?.remove(at:row)
                            if rows[id]?.isEmpty == true { rows[id] = [empty] }
                        } label: {Image(systemName:"minus.circle")}.buttonStyle(.borderless).foregroundStyle(.secondary)
                            .accessibilityLabel("移除第" + String(row+1) + "行").disabled(records.count == 1 && records[row].allSatisfy(\.isEmpty))
                    }
                }
            }
        }.padding(14)
        .overlay(RoundedRectangle(cornerRadius:9).strokeBorder(line))
    }
    private var structuredInput: String {
        let fields = (meta.desk?.fields ?? []).compactMap { key -> String? in
            guard let value = parameters[key], !value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return nil }
            return key + "：" + value
        }
        var lines:[String] = []
        if let action, let sheet = action.worksheet {
            for row in rows[action.id] ?? [] {
                let cells = zip(sheet.dropFirst(),row).compactMap { label,value in
                    value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ? nil : label + "：" + value
                }
                if !cells.isEmpty { lines.append(cells.joined(separator:"；")) }
            }
            if !lines.isEmpty { lines.insert(sheet[0],at:0) }
        }
        return ([field] + lines + fields).filter { !$0.isEmpty }.joined(separator:"\n")
    }
    private var reader: some View {
        VStack(alignment:.leading,spacing:10) {
            HStack { Label("论文原文",systemImage:"doc.text").font(.headline); Spacer()
                Button("导入论文…",action:importPaper)
            }
            if !papers.isEmpty {
                Picker("当前论文",selection:$paperID) { ForEach(papers) { Text($0.name).tag($0.id) } }
                if sections.indices.contains(section) {
                    ScrollView { Text(sections[section]).font(.system(size:16,design:.serif)).lineSpacing(5).frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled).padding(12) }
                        .frame(height:layoutWidth > 630 ? 320 : 200).background(ink.opacity(0.05),in:RoundedRectangle(cornerRadius:9))
                        .overlay(RoundedRectangle(cornerRadius:9).strokeBorder(ink.opacity(0.12)))
                    HStack { Button { section -= 1 } label: { Image(systemName:"chevron.left") }.disabled(section == 0)
                        Text("原文分段 \(section+1) / \(sections.count)").font(.caption.monospacedDigit())
                        Button { section += 1 } label: { Image(systemName:"chevron.right") }.disabled(section+1 >= sections.count)
                    }.buttonStyle(.borderless)
                }
            } else { Text("导入带文字层的 PDF 或文本，随后可以按页精读和摘取证据。").foregroundStyle(.secondary) }
        }
    }
    private func loadPaper() async {
        sections = []; section = 0; readerMessage = ""
        let id = paperID
        guard !id.isEmpty, let p = project else { return }
        do {
            let m:Material = try await client.request("/api/projects/" + p.id + "/materials/" + id)
            guard !Task.isCancelled, paperID == id else { return }
            let raw = m.content ?? ""
            if raw.hasPrefix("〔第 ") { sections = raw.components(separatedBy:"\n\n〔第 ").enumerated().map { $0.offset == 0 ? $0.element : "〔第 " + $0.element } }
            else {
                var rest = raw[...]
                while !rest.isEmpty { let part = rest.prefix(3000); sections.append(String(part)); rest = rest.dropFirst(part.count) }
            }
        } catch { if !Task.isCancelled { readerMessage = error.localizedDescription } }
    }
}
