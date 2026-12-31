import SwiftUI
import AVFoundation
import UniformTypeIdentifiers

struct AssistantDesk: View {
    @ObservedObject var client:WorkbenchAPIClient
    let manageConnections:()->Void
    @State private var remembered:[String:[String]]=[:]
    @State private var history:[String]=[]
    @State private var prompt=""
    @State private var pendingQuestion=""
    @State private var effortByModel:[String:String]=[:]
    private var choice:ModelChoice? {client.providers.first{$0.id==provider}?.models?.first{$0.id==model}}
    private var levels:[String]{choice?.efforts ?? []}
    private var effort:String {let saved=effortByModel[provider+"/"+model] ?? "";return levels.contains(saved) ? saved : ""}
    private func levelName(_ value:String)->String {["":"默认","none":"关闭","minimal":"最低","low":"低","medium":"中","high":"高","xhigh":"很高","max":"最高","ultra":"极高"][value] ?? value}
    private var canSend:Bool{!busy && !prompt.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && !model.isEmpty && (kind=="chat" || (mediaRows.contains{$0.model==model && $0.provider==provider} && (kind != "video" || job.isEmpty)))}

    @State private var provider=""
    @State private var model=""
    @State private var note=""
    @State private var attachment=""
    @State private var frames:[String]=[]
    @AppStorage("assistant.video.session") private var jobSession=""
    @AppStorage("assistant.video.prompt") private var jobPrompt=""
    @State private var picker=false
    @State private var busy=false
    @State private var project=""
    @State private var kind="chat"
    @State private var inventory:[PriceRow]=[]
    @AppStorage("assistant.video.job") private var job=""
    @AppStorage("assistant.video.provider") private var jobProvider=""
    @State private var output=""
    struct ThreadRow:Decodable,Identifiable {let id,title:String}
    struct ThreadList:Decodable {let sessions:[ThreadRow]}
    struct Messages:Decodable {let history:[String]}
    @State private var threads:[ThreadRow]=[]
    @State private var session=""
    func refreshThreads()async throws{let list:ThreadList=try await client.request("/api/assistant/history");threads=list.sessions}
    private var mediaRows:[PriceRow]{inventory.filter{$0.mediaKind==kind}.sorted{client.favorites.contains($0.id) && !client.favorites.contains($1.id)}}
    var body:some View {
        VStack(spacing:0){
            HStack(spacing:12){Image(systemName:"bubble.left.and.bubble.right.fill").foregroundStyle(.indigo)
                Text("对话与 Agent").font(.title3.bold());Spacer()
                Menu("对话历史"){ForEach(threads){row in Button(row.title){Task{do{let msgs:Messages=try await client.request("/api/assistant/history?id="+row.id);history=msgs.history;session=row.id;prompt="";frames=[];attachment="";output=""}catch{note=error.localizedDescription}}}}}.disabled(busy)
                Button("新对话"){session="";history=[];prompt="";frames=[];attachment="";output="";note=""}.disabled(busy)
            }.padding(.horizontal,24).padding(.vertical,14)
            Divider()
            VStack(alignment:.leading,spacing:10){
                HStack{Picker("任务",selection:$kind){Text("对话").tag("chat");Text("生成图片").tag("image");Text("生成视频").tag("video")}.pickerStyle(.segmented).labelsHidden().frame(maxWidth:320)
                    Spacer();Picker("关联课题",selection:$project){Text("独立对话").tag("");ForEach(client.projects){p in Text(p.title).tag(p.id)}}.labelsHidden().fixedSize()
                }.disabled(busy)
            if kind != "chat" {
                Menu {
                    ForEach(client.providers){p in
                        let rows=mediaRows.filter{$0.provider==p.id}
                        if !rows.isEmpty {Menu(p.name+" · "+String(rows.count)+(rows.first?.needsUnlock==true ? " · 待解锁" : "")){ForEach(rows){r in Button(r.name){provider=p.id;model=r.model}}}}
                    }
                } label:{Label(mediaRows.first(where:{$0.model==model && $0.provider==provider}).map{ row in (client.providers.first{$0.id==row.provider}?.name ?? row.provider)+" · "+row.name} ?? "选择生成模型",systemImage:"cpu")}
                .disabled(mediaRows.isEmpty || busy)
                if mediaRows.isEmpty{Text("当前连接尚未返回兼容的生成模型").foregroundStyle(.secondary)}
                if kind=="video" && !job.isEmpty{Button("检查视频任务"){media(check:true)}.disabled(busy)}
                if !output.isEmpty{Button("打开生成文件"){NSWorkspace.shared.open(URL(fileURLWithPath:output))}}
            }
            }.padding(.horizontal,24).padding(.vertical,12)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment:.leading,spacing:18){
                        if history.isEmpty && pendingQuestion.isEmpty {
                            VStack(spacing:10){Image(systemName:"bubble.left.and.text.bubble.right").font(.system(size:34)).foregroundStyle(.indigo)
                                Text(kind=="chat" ? "开始新对话" : kind=="image" ? "描述你想生成的图片" : "描述你想生成的视频").font(.title2.weight(.semibold))
                            }.frame(maxWidth:.infinity).padding(.vertical,64)
                        }
                        ForEach(history.indices,id:\.self){i in
                            let raw=history[i], user=raw.hasPrefix("用户：")
                            messageBubble(raw.hasPrefix("用户：") || raw.hasPrefix("助手：") ? String(raw.dropFirst(3)) : raw,user:user)
                        }
                        if !pendingQuestion.isEmpty {messageBubble(pendingQuestion,user:true);Label("正在回复…",systemImage:"ellipsis.bubble").foregroundStyle(.secondary)}
                        Color.clear.frame(height:1).id("bottom")
                    }.frame(maxWidth:800).frame(maxWidth:.infinity).padding(.horizontal,24).padding(.vertical,16)
                }.onChange(of:history,initial:true){_,_ in proxy.scrollTo("bottom",anchor:.bottom)}.onChange(of:pendingQuestion){_,_ in proxy.scrollTo("bottom",anchor:.bottom)}
            }
            VStack(alignment:.leading,spacing:10){
                if !note.isEmpty{Text(note).font(.callout).foregroundStyle(.secondary)}
                if !attachment.isEmpty && kind=="chat"{Button {frames=[];attachment=""} label:{Label(attachment+" ×",systemImage:"paperclip")}.disabled(busy)}
                ZStack(alignment:.topLeading){
                    if prompt.isEmpty{Text(kind=="chat" ? "写消息…" : "输入生成要求…").foregroundStyle(.secondary).padding(.leading,5).padding(.top,2).allowsHitTesting(false)}
                    ChatMessageEditor(text:$prompt,editable:!busy,send:submit).frame(minHeight:44,maxHeight:72)
                }
                HStack(spacing:9){
                    if kind=="chat" {
                        Button{attach()} label:{Label("附件",systemImage:"paperclip")}.help("选择图片或视频")
                        Button(choice?.name ?? "选择模型"){picker=true}.popover(isPresented:$picker){ModelList(favorites:client.favorites,providers:client.providers,allowUnlock:true,selectedProvider:provider,selectedModel:model){p,m in provider=p;model=m;picker=false} settings:{picker=false;manageConnections()}}
                        Menu("思考 · "+levelName(effort)){ForEach([""]+levels,id:\.self){e in Button{effortByModel[provider+"/"+model]=e} label:{if e==effort{Label(levelName(e),systemImage:"checkmark")}else{Text(levelName(e))}}}}
                            .disabled(levels.isEmpty).help(levels.isEmpty ? "此模型按默认方式推理" : "思考程度")
                    }
                    Spacer()
                    Button(action:submit) {Label("发送",systemImage:"arrow.up")}.keyboardShortcut(.return,modifiers:.command).buttonStyle(.borderedProminent).tint(.indigo).disabled(!canSend).help("⌘↩ 发送，↩ 换行")
                }.buttonStyle(.borderless).disabled(busy)
            }.padding(14).background(Color(nsColor:.controlBackgroundColor),in:RoundedRectangle(cornerRadius:16)).overlay(RoundedRectangle(cornerRadius:16).stroke(.secondary.opacity(0.26))).frame(maxWidth:800).padding(.horizontal,24).padding(.bottom,18)
        }.onChange(of:kind){old,_ in remembered[old]=[provider,model];output="";if let pair=remembered[kind], !pair[1].isEmpty {provider=pair[0];model=pair[1]}else if kind=="chat"{let first=client.favoriteChoices().first;provider=first?.0 ?? "";model=first?.1.id ?? ""}else{provider=mediaRows.first?.provider ?? "";model=mediaRows.first?.model ?? ""}}.task{if model.isEmpty{if let first=client.favoriteChoices().first{provider=first.0;model=first.1.id}else if let p=client.providers.first(where:{$0.available}),let m=p.models?.first{provider=p.id;model=m.id}};struct List:Decodable{let rows:[PriceRow]};inventory=(try? await client.request("/api/model-prices") as List)?.rows ?? [];do{try await refreshThreads();if let row=threads.first{let msgs:Messages=try await client.request("/api/assistant/history?id="+row.id);history=msgs.history;session=row.id}}catch{note=error.localizedDescription}}
    }
    private func messageBubble(_ text:String,user:Bool)->some View {
        HStack(alignment:.top,spacing:10){
            if user{Spacer(minLength:40)}else{Image(systemName:"sparkles").foregroundStyle(.indigo).frame(width:28,height:28).background(.indigo.opacity(0.10),in:RoundedRectangle(cornerRadius:8))}
            VStack(alignment:user ? .trailing : .leading,spacing:5){
                Text(user ? "你" : "科研助手").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                Text(text).textSelection(.enabled).lineSpacing(3).padding(user ? 12 : 2).background(user ? Color.indigo.opacity(0.11) : Color.clear,in:RoundedRectangle(cornerRadius:14))
            }
            if !user{Spacer(minLength:18)}
        }
    }
    private func submit(){guard canSend else{return};if kind=="chat"{send()}else{media(check:false)}}
    func media(check:Bool){
        busy=true;note="正在访问媒体模型…"
        Task{defer{busy=false};do{struct Reply:Decodable{let status:String;let file,job,id:String?;let history:[String]?}
            try await unlockIfNeeded(check ? jobProvider : provider)
            var body:[String:Any]=["provider":check ? jobProvider : provider,"model":model,"kind":kind,"prompt":prompt,"session":session,"saveHistory":true];if check{body["job"]=job;body["session"]=jobSession;body["prompt"]=jobPrompt}
            let reply:Reply=try await client.request("/api/media",method:"POST",body:body)
            if let id=reply.job{job=id;if !check{jobProvider=provider;jobSession=reply.id ?? session;jobPrompt=prompt;if let id=reply.id{session=id;history=reply.history ?? [];try await refreshThreads()}}}
            if let path=reply.file{if !check || jobSession==session{output=path};if let id=reply.id, !check || jobSession==session{session=id;history=reply.history ?? [];try await refreshThreads()};if check{job=""}}
            if reply.status=="failed" || reply.status=="cancelled"{job=""};note=["queued":"已排队","in_progress":"生成中","completed":"已保存","failed":"生成失败"][reply.status] ?? reply.status
        }catch{note=error.localizedDescription}}
    }
    func attach(){
        let panel=NSOpenPanel();panel.allowedContentTypes=[.image,.movie];guard panel.runModal() == .OK,let url=panel.url else{return}
        do {
            var imgs:[NSImage]=[]
            if let img=NSImage(contentsOf:url){imgs=[img]}else{
                let asset=AVURLAsset(url:url),g=AVAssetImageGenerator(asset:asset);g.appliesPreferredTrackTransform=true;g.maximumSize=CGSize(width:800,height:800)
                for fraction in [0.1,0.5,0.9]{let cg=try g.copyCGImage(at:CMTime(seconds:asset.duration.seconds*fraction,preferredTimescale:600),actualTime:nil);imgs.append(NSImage(cgImage:cg,size:.zero))}
            }
            let encoded=imgs.compactMap{img -> String? in
                let scale=min(1,800/max(1,max(img.size.width,img.size.height)));let size=CGSize(width:max(1,img.size.width*scale),height:max(1,img.size.height*scale))
                let small=NSImage(size:size);small.lockFocus();img.draw(in:CGRect(origin:.zero,size:size));small.unlockFocus()
                guard let bytes=small.tiffRepresentation,let jpeg=NSBitmapImageRep(data:bytes)?.representation(using:.jpeg,properties:[.compressionFactor:0.7])else{return nil}
                return "data:image/jpeg;base64,"+jpeg.base64EncodedString()
            };guard !encoded.isEmpty else{throw CocoaError(.fileReadCorruptFile)};frames=encoded;attachment=url.lastPathComponent;note="将随消息发送 "+String(frames.count)+" 张画面"
        }catch{note=error.localizedDescription}
    }
    func unlockIfNeeded(_ channel:String) async throws {
        guard client.providers.first(where:{$0.id==channel})?.status=="needs_config" else{return}
        guard LocalService.ownedURL==client.baseURL,let secret=KeychainStore.shared.read(forAccount:"model."+channel,interactive:true) else {throw NSError(domain:"Workbench",code:1,userInfo:[NSLocalizedDescriptionKey:"未取得渠道密钥，请在模型连接中解锁此渠道"])}
        _ = try await client.requestData("/api/local/model-connection",method:"POST",body:["id":channel,"key":secret])
        await client.refreshAll()
    }
    func send(){let question=prompt,requestedEffort=effort;pendingQuestion=question;prompt="";busy=true;note=""
        Task{defer{busy=false;pendingQuestion=""};do{struct Reply:Decodable{let id:String;let history:[String]}
            try await unlockIfNeeded(provider)
            let reply:Reply=try await client.request("/api/assistant",method:"POST",body:["prompt":question,"provider":provider,"model":model,"session":session,"project":project,"images":frames,"reasoningEffort":requestedEffort])
            session=reply.id;history=reply.history;frames=[];attachment="";try? await refreshThreads()
        }catch{prompt=question;note=error.localizedDescription}}
    }
}

struct AdvisorResult:Decodable,Identifiable {let provider,model,reason:String;let score:Int;var id:String{provider+"/"+model}}
struct PriceRow:Decodable,Identifiable {let provider,model,mode,name,mediaKind:String;let needsUnlock:Bool?;let input,output,batchInput,batchOutput,perImage,perSecond:Double?;var id:String{provider+"/"+model}}
