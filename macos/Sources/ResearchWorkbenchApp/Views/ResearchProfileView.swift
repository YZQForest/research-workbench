import SwiftUI
import WebKit

struct ResearchProfileView: View {
    @ObservedObject var client: WorkbenchAPIClient

    var body: some View {
        ProfilePage(client: client).id(client.baseURL)
    }
}

private struct ProfilePage: NSViewRepresentable {
    let client: WorkbenchAPIClient
    @Environment(\.colorScheme) private var colorScheme

    func makeCoordinator() -> Coordinator { Coordinator(client: client) }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "profileAPI")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        guard let directory = Bundle.main.resourceURL?.appendingPathComponent("web"),
              let style = try? String(contentsOf: directory.appendingPathComponent("profile.css"), encoding: .utf8),
              let script = try? String(contentsOf: directory.appendingPathComponent("profile.js"), encoding: .utf8) else {
            view.loadHTMLString("<p>个人主页资源缺失，请重新打开完整的科研工作台 App。</p>", baseURL: nil)
            return view
        }
        let theme = colorScheme == .dark ? "dark" : "light"
        view.loadHTMLString("""
            <!doctype html><html lang="zh-CN" data-theme="\(theme)"><head><meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <style>html{background:#fff}html[data-theme=dark]{background:#1b2320}body{margin:0}\(style)</style></head>
            <body><main class="rp"></main><script>\(script)
            window.mountResearchProfile(document.querySelector('main'), async(path,method='GET',body=null)=>{
              try {return await window.webkit.messageHandlers.profileAPI.postMessage({path,method,body});}
              catch(e){throw new Error(String(e.message||e));}
            });</script></body></html>
            """, baseURL: nil)
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        let theme = colorScheme == .dark ? "dark" : "light"
        if context.coordinator.theme != theme {
            context.coordinator.theme = theme
            view.evaluateJavaScript("document.documentElement.dataset.theme='\(theme)'", completionHandler: nil)
        }
    }

    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "profileAPI", contentWorld: .page)
        view.navigationDelegate = nil
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
        let client: WorkbenchAPIClient
        var theme = ""
        init(client: WorkbenchAPIClient) { self.client = client }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
            guard message.frameInfo.isMainFrame, let payload = message.body as? [String: Any],
                  let rawPath = payload["path"] as? String, let method = payload["method"] as? String,
                  let url = URLComponents(string: rawPath), url.host == nil, url.scheme == nil, url.fragment == nil,
                  (method == "GET" && ["/api/profile", "/api/analytics/model-usage", "/api/analytics/account-quotas"].contains(url.percentEncodedPath)) ||
                    (method == "PUT" && rawPath == "/api/profile") else {
                replyHandler(nil, "无效的资料请求"); return
            }
            let fields = ["nickname", "github_handle", "bio", "researchAreas"]
            let body = (payload["body"] as? [String: Any])?.filter { fields.contains($0.key) }
            Task {
                do {
                    let data = try await client.requestData(rawPath, method: method, body: body)
                    replyHandler(try JSONSerialization.jsonObject(with: data), nil)
                } catch { replyHandler(nil, error.localizedDescription) }
            }
        }
    }
}
