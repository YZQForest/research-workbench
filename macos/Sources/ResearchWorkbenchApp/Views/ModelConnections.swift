import SwiftUI

struct ModelConnections: View {
    @ObservedObject var client: WorkbenchAPIClient
    @State private var savingFavorite=false
    @State private var filter=""
    @State private var rates:[PriceRow]=[]
    @State private var apiConnection = "prov_openai_api"
    @State private var key = ""
    @State private var message = ""
    @State private var adding = false
    @State private var newName = ""
    @State private var address = ""
    @State private var loading = false
    var body: some View {
        VStack(alignment:.leading,spacing:16) {
            HStack {
                Label("模型连接",systemImage:"cpu").font(.title2.bold())
                Spacer()
                Button("重新读取 Codex 模型") { discover() }.disabled(loading)
            }
            VStack(alignment:.leading,spacing:10) {
                Text("我的供应商").font(.headline)
                TextField("搜索渠道中的模型",text:$filter).textFieldStyle(.roundedBorder)
                if client.providers.filter(\.available).isEmpty { Text("选择下方的供应商，验证后即可在任务中切换模型。").foregroundStyle(.secondary) }
                ForEach(client.providers.filter { $0.id.hasPrefix("compatible_") || $0.available || !($0.models ?? []).isEmpty }){p in DisclosureGroup(p.name+" · "+(p.status=="needs_config" ? "待配置" : String(rates.filter{$0.provider==p.id}.count)+" 个模型")){
                    if (p.models ?? []).isEmpty{Text("配置此供应商并读取模型后，目录会显示在这里。").foregroundStyle(.secondary)}
                    ForEach(rates.filter{$0.provider==p.id && (filter.isEmpty || $0.name.localizedCaseInsensitiveContains(filter) || $0.model.localizedCaseInsensitiveContains(filter))}){m in HStack(alignment:.top){
                        Toggle("常用",isOn:Binding(get:{client.favorites.contains(m.id)},set:{ selected in
                            savingFavorite=true
                            Task{defer{savingFavorite=false};do{let saved:WorkbenchAPIClient.Favorites=try await client.request("/api/model-favorites",method:"PUT",body:["provider":p.id,"model":m.model,"selected":selected]);client.favorites=Set(saved.ids)}catch{message=error.localizedDescription}}
                        })).toggleStyle(.checkbox).disabled(savingFavorite)
                        DisclosureGroup(m.name){
                        let r:PriceRow?=m
                        Text(p.channel_type=="subscription" ? "计入订阅额度" : "美元 / 百万 Token（目录参考价）")
                        Text("在线输入 / 输出："+amount(r?.input)+" / "+amount(r?.output))
                        Text("批量输入 / 输出："+amount(r?.batchInput)+" / "+amount(r?.batchOutput))
                        if let price=r?.perImage{Text("每张图片："+String(price)+" 美元")}
                        if let price=r?.perSecond{Text("每秒生成："+String(price)+" 美元")}
                    }}.padding(.leading,12)}
                }}
            }.padding(16).background(.quaternary.opacity(0.5),in:RoundedRectangle(cornerRadius:12))
            Divider()
            Text("连接模型供应商").font(.title3.bold())
            Picker("供应商",selection:$apiConnection) {
                ForEach(client.providers.filter { $0.channel_type == "api_key" && ($0.id.hasSuffix("_api") || $0.id.hasPrefix("compatible_")) }) { p in Text(p.name).tag(p.id) }
            }.disabled(loading).onChange(of:apiConnection) { _,_ in key = ""; message = "" }
            if LocalService.ownedURL == client.baseURL {
                SecureField("输入所选供应商的 API 密钥",text:$key).textFieldStyle(.roundedBorder)
                Text("密钥保存在这台 Mac 的钥匙串。模型清单从所选账户读取。").font(.caption).foregroundStyle(.secondary)
                Button("解锁此渠道已保存的密钥") {
                    if let saved=KeychainStore.shared.read(forAccount:"model."+apiConnection,interactive:true){key=saved;configure(existing:true)}else{message="未取得此渠道的密钥，可以在上方重新输入。"}
                }.disabled(loading)
                Button("验证并读取模型") { configure() }.buttonStyle(.borderedProminent).disabled(key.isEmpty || loading)
            } else {
                let env = client.providers.first { $0.id == apiConnection }?.credential_ref?.replacingOccurrences(of:"env:",with:"") ?? ""
                Text("在本机设置 " + env + " 并重启工作台服务后，读取该账户的模型。").textSelection(.enabled)
                Button("读取账户模型") { configure() }.disabled(loading)
            }
            DisclosureGroup("添加其他兼容供应商",isExpanded:$adding) {
                VStack(alignment:.leading,spacing:8) {
                    TextField("供应商名称",text:$newName)
                    TextField("OpenAI 兼容接口根地址，含版本路径",text:$address)
                    Button("添加连接") { addCompatible() }.disabled(loading || newName.isEmpty || address.isEmpty)
                }.textFieldStyle(.roundedBorder).padding(.top,8)
            }
            if loading { ProgressView().controlSize(.small) }
            if !message.isEmpty { Text(message).textSelection(.enabled) }
        }.task(id:client.providers.map{$0.models?.count ?? 0}){struct Reply:Decodable{let rows:[PriceRow]};rates=(try? await client.request("/api/model-prices") as Reply)?.rows ?? []}.padding(26).frame(maxWidth:820,alignment:.leading)
    }
    private func amount(_ v:Double?)->String{v.map{String($0)} ?? "未提供"}
    private func addCompatible() {
        loading = true
        Task { defer { loading = false }; do {
            struct Reply:Decodable { let provider:ProviderProfile }
            let result:Reply = try await client.request("/api/providers/compatible",method:"POST",body:["name":newName,"baseURL":address])
            await client.refreshAll(); apiConnection = result.provider.id; key = ""; newName = ""; address = ""; adding = false
        } catch { message = error.localizedDescription } }
    }
    private func discover() {
        loading = true
        Task { defer { loading = false }; do {
            struct Response:Decodable { struct Info:Decodable {let note:String}; let discovery:Info }
            let res:Response = try await client.request("/api/providers/codex/discover",method:"POST")
            await client.refreshAll(); message = res.discovery.note
        } catch { message = error.localizedDescription } }
    }
    private func configure(existing:Bool=false) {
        let id = apiConnection, secret = key.trimmingCharacters(in:.whitespacesAndNewlines)
        loading = true
        Task { defer { loading = false }; do {
            struct Saved:Decodable { let count:Int }
            let local = LocalService.ownedURL == client.baseURL
            let response:Saved
            if local {
                response = try await client.request("/api/local/model-connection",method:"POST",body:["id":id,"key":secret])
            } else {
                response = try await client.request("/api/providers/" + id + "/refresh-models",method:"POST")
            }
            let persisted = existing || !local || KeychainStore.shared.save(secret:secret,forAccount:"model." + id)
            if persisted && local && id.hasPrefix("compatible_") {
                let defaults = UserDefaults.standard
                let ids = Set(defaults.stringArray(forKey:"compatibleConnections") ?? []).union([id])
                defaults.set(Array(ids),forKey:"compatibleConnections")
            }
            key = ""; await client.refreshAll()
            message = persisted ? "已连接，可选择 \(response.count) 个模型。" : "本次连接已生效。钥匙串写入失败，重启后需要重新连接。"
        } catch { message = error.localizedDescription } }
    }
}

struct ModelList: View {
    let favorites:Set<String>
    let providers:[ProviderProfile]
    var allowUnlock=false
    func selectable(_ p:ProviderProfile)->Bool{p.available || (allowUnlock && p.enabled != false && p.status=="needs_config" && p.last_tested_at?.isEmpty==false && !(p.models ?? []).isEmpty)}
    let selectedProvider:String
    let selectedModel:String
    let choose:(String,String)->Void
    let settings:()->Void
    @State private var query = ""
    @State private var scope = ""
    @State private var all=false
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("选择模型").font(.headline)
            if !favorites.isEmpty{Picker("目录",selection:$all){Text("常用模型").tag(false);Text("全部模型").tag(true)}.pickerStyle(.segmented)}
            Picker("供应商",selection:$scope){Text("全部已连接").tag("");ForEach(providers.filter(selectable)){p in Text(p.name).tag(p.id)}}.onAppear{scope=favorites.isEmpty ? selectedProvider : "";all = !providers.contains{p in selectable(p) && (p.models ?? []).contains{favorites.contains(p.id+"/"+$0.id)}}}
            TextField("搜索模型",text:$query).textFieldStyle(.roundedBorder)
            ScrollView {
                VStack(alignment:.leading,spacing:6) {
                    ForEach(providers.filter{selectable($0) && (scope.isEmpty || $0.id==scope)}) { p in
                        if all || favorites.isEmpty || (p.models ?? []).contains(where:{favorites.contains(p.id+"/"+$0.id)}){ Text(p.name + (p.status=="needs_config" ? " · 待解锁" : "")).font(.caption.bold()).foregroundStyle(.secondary).padding(.top,6) }
                        if selectable(p) {
                            ForEach((p.models ?? []).filter { (all || favorites.isEmpty || favorites.contains(p.id+"/"+$0.id)) && (query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query)) }) { m in
                                Button { choose(p.id,m.id) } label:{
                                    HStack { Text(m.name);Spacer();if selectedProvider == p.id && selectedModel == m.id {Image(systemName:"checkmark")} }.padding(.vertical,4).contentShape(Rectangle())
                                }.buttonStyle(.plain)
                            }
                        } else { Text(WorkbenchStatusFormatter.label(for:p.status)).font(.caption) }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
            Divider()
            Button("连接其他供应商…",action:settings)
        }.padding(14).frame(width:300,height:365)
    }
}
