import Foundation

@MainActor
enum LocalService {
    static var child: Process?
    static let sessionID = UUID().uuidString
    static var ownedURL: URL?

    static func prepare(at url: URL) async throws {
        guard url.host == "127.0.0.1" || url.host == "localhost" else { return }
        guard (url.port == 18920 || ProcessInfo.processInfo.environment["WORKBENCH_URL"] != nil) else { return }
        guard let resources = Bundle.main.resourceURL,
              FileManager.default.fileExists(atPath: resources.appendingPathComponent("runtime/node").path) else { return }
        func available() async throws -> Bool {
            var request = URLRequest(url: url.appendingPathComponent("api/health"))
            request.timeoutInterval = 1
            guard let (data, _) = try? await URLSession.shared.data(for:request),
                  let json = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
                  json["promptRegistryVersion"] != nil else { return false }
            guard let bundleVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, json["version"] as? String == bundleVersion else {
                throw NSError(domain:"Workbench",code:2,userInfo:[NSLocalizedDescriptionKey:"请退出正在运行的旧版工作台，再点击刷新以启动新版服务。"])
            }
            return true
        }
        if try await available() { return }
        let folder = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("reaserchworkbench")
        let legacy = FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("ResearchWorkbench")
        if !FileManager.default.fileExists(atPath:folder.path), FileManager.default.fileExists(atPath:legacy.path) {
            try FileManager.default.moveItem(at:legacy,to:folder)
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let process = Process()
        process.executableURL = resources.appendingPathComponent("runtime/node")
        process.arguments = [resources.appendingPathComponent("server/src/index.mjs").path]
        process.currentDirectoryURL = folder
        var env = ProcessInfo.processInfo.environment
        env["WORKBENCH_DATA_DIR"] = env["WORKBENCH_DATA_DIR"] ?? folder.path
        env["WORKBENCH_PORT"] = String(url.port ?? 18920)
        env["WORKBENCH_HOST"] = "127.0.0.1"
        env["WORKBENCH_PARENT_PID"] = String(ProcessInfo.processInfo.processIdentifier)
        env["PATH"] = folder.appendingPathComponent(".venv/bin").path + ":" + NSHomeDirectory() + "/.local/bin:/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin:" + (env["PATH"] ?? "/usr/bin:/bin")
        var saved: [String:String] = [:]
        struct Preset: Decodable { let id: String }
        let catalogURL = resources.appendingPathComponent("server/src/providers/catalog.json")
        let presets = try JSONDecoder().decode([Preset].self, from: Data(contentsOf:catalogURL))
        for id in presets.map(\.id) + (UserDefaults.standard.stringArray(forKey:"compatibleConnections") ?? []) {
            if let key = KeychainStore.shared.read(forAccount:"model." + id) { saved[id] = key }
        }
        env["WORKBENCH_SAVED_CONNECTIONS"] = String(data:try JSONEncoder().encode(saved),encoding:.utf8)
        env["WORKBENCH_DESKTOP_SESSION"] = sessionID
        process.environment = env
        let log = folder.appendingPathComponent("service.log")
        if !FileManager.default.fileExists(atPath: log.path) { FileManager.default.createFile(atPath: log.path, contents: nil) }
        let handle = try FileHandle(forWritingTo: log)
        try handle.seekToEnd()
        process.standardError = handle
        process.standardOutput = handle
        if child?.isRunning != true { try process.run(); child = process; ownedURL = url }
        for _ in 0..<160 {
            if try await available() { return }
            if child?.isRunning == false { break }
            try await Task.sleep(for: .milliseconds(250))
        }
        throw NSError(domain: "Workbench", code: 1, userInfo: [NSLocalizedDescriptionKey: "本地服务未就绪，可查看 " + log.path])
    }
}
