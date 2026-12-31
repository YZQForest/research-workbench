import SwiftUI
import Vision

struct Consultation: View {
    @ObservedObject var client: WorkbenchAPIClient
    let project: ProjectDetail?
    let stageKey: String
    let candidate: String
    var researchPath = "adaptive"
    let onAdopt: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var projectTitle = ""
    @State private var boundProject = ""
    private var stage: StageMeta? { client.workflowStages.first { $0.key == stageKey } }
    @State private var source = "Gemini"
    @State private var question = ""
    @State private var excerpt = ""
    @State private var draft = ""
    @State private var response = ""
    @State private var adopted = ""
    @State private var session = ""
    @State private var note = ""
    @State private var busy = false
    @State private var history: [Record] = []
    struct Record: Decodable, Identifiable {
        let id, prompt_text, target_service, response_text: String
        let adoptedItems: [String]?
    }
    struct History: Decodable { let sessions:[Record] }
    struct Reply: Decodable { let session: Record }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack { Text("问其他 AI").font(.title2.bold()); Spacer(); Button("关闭") { dismiss() }.disabled(busy) }
            if session.isEmpty {
                Text(stage?.desk?.title ?? stageKey).font(.headline).foregroundStyle(.secondary)
                if !history.isEmpty {
                    Menu("继续本阶段咨询（" + String(history.count) + "）") {
                        ForEach(history) { record in
                            let question = record.prompt_text.components(separatedBy:"补充说明：").last ?? ""
                            Button(record.target_service + " · " + String(question.prefix(36))) {
                                session = record.id; draft = record.prompt_text; source = record.target_service
                                response = record.response_text; adopted = (record.adoptedItems ?? []).joined(separator:"\n")
                            }
                        }
                    }
                }
                if project == nil { TextField("为这次咨询取一个课题名",text:$projectTitle) }
                Picker("向谁提问",selection:$source) {
                    ForEach(["Gemini","ChatGPT","Claude","DeepSeek","Kimi","通义千问","其他 AI"],id:\.self) { Text($0) }
                }
                Text("咨询问题").font(.headline)
                TextField("你希望对方检查什么？",text:$question,axis:.vertical)
                TextField("允许带出的选段（可留空）",text:$excerpt,axis:.vertical).lineLimit(3...8)
                Button("生成提问稿") { generate() }.buttonStyle(.borderedProminent).disabled(busy || question.isEmpty || (project == nil && projectTitle.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty))
            } else {
                Text("提问稿").font(.headline)
                ScrollView { Text(draft).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) }.frame(maxHeight:130)
                HStack {
                    Button("复制提问稿") { ScreenCaptureHelper.copyToClipboard(draft) }
                    Button("粘贴回答") { response = ScreenCaptureHelper.readClipboardText() }
                    Button("读取屏幕选区") { capture() }
                }
                TextEditor(text:$response).border(Color.secondary.opacity(0.3))
                TextField("采纳哪些内容？",text:$adopted,axis:.vertical)
                Button("保存问答并带回课题") { save() }.disabled(busy || response.isEmpty)
            }
            if !note.isEmpty { Text(note).foregroundStyle(.secondary) }
            Spacer(minLength:0)
        }.textFieldStyle(.roundedBorder).padding(22).onAppear { question = stage?.desk?.question ?? ""; boundProject = project?.id ?? "" }
        .task(id:project?.id) {
            guard let id = project?.id else { return }
            do { let reply:History = try await client.request("/api/projects/" + id + "/external-ai?stageKey=" + stageKey)
                history = reply.sessions
            } catch { if !Task.isCancelled { note = error.localizedDescription } }
        }
    }
    private func generate() {
        busy = true
        Task { defer { busy = false }; do {
            if boundProject.isEmpty {
                await client.createProject(title:projectTitle, direction:question,startingStage:stageKey,researchPath:researchPath)
                guard let created = client.activeProjectDetail else { note = client.statusMessage; return }
                boundProject = created.id; client.activeStageKey = stageKey
            }
            let result: Reply = try await client.request("/api/projects/" + boundProject + "/external-ai/draft",method:"POST",body:[
                "stageKey":stageKey,"stageName":stage?.desk?.title ?? stageKey,
                "candidateId":candidate,"userQuestion":question,"targetService":source,
                "selectedFiles":excerpt.isEmpty ? [] : [["label":"用户选段","content":excerpt]]
            ])
            session = result.session.id; draft = result.session.prompt_text
        } catch { note = error.localizedDescription } }
    }
    private func capture() {
        let result = ScreenCaptureHelper.captureInteractiveRegion()
        guard let path = result.imagePath else { note = result.note; return }
        defer { try? FileManager.default.removeItem(atPath:path) }
        do {
            let request = VNRecognizeTextRequest(); request.recognitionLanguages = ["zh-Hans","en-US"]
            try VNImageRequestHandler(url:URL(fileURLWithPath:path)).perform([request])
            response = request.results?.compactMap { $0.topCandidates(1).first?.string }.joined(separator:"\n") ?? ""
            note = response.isEmpty ? "未识别到文字，可以粘贴回答。" : "请校对识别出的文字。"
        } catch { note = error.localizedDescription }
    }
    private func save() {
        busy = true
        Task { defer { busy = false }; do {
            let _: Reply = try await client.request("/api/projects/" + boundProject + "/external-ai/" + session + "/response",method:"POST",body:[
                "responseText":response,"captureMethod":"manual_review","adoptedItems":adopted.isEmpty ? [] : [adopted]
            ])
            onAdopt(adopted.isEmpty ? "" : "结合 " + source + " 的意见（" + session + "）修改当前版本：\n" + adopted)
        } catch { note = error.localizedDescription } }
    }
}
