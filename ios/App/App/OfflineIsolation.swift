import SwiftUI
import UIKit
import WebKit

/// Rules WebKit applies to every load in the web view. Unlike the page's own policy they also cover
/// preconnect, name lookup hints, framed files and scripts running in workers.
enum OfflineContentRules {
    static let source = """
    [{"trigger": {"url-filter": "^https?:"}, "action": {"type": "block"}},
     {"trigger": {"url-filter": "^wss?:"}, "action": {"type": "block"}}]
    """

    @MainActor
    static func compile() async -> WKContentRuleList? {
        try? await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "songseal-offline", encodedContentRuleList: source)
    }
}

/// The only native calls the page may make.
/// Capacitor adds an HTTP client, and its file plugin a downloader. Both use the network from the
/// app's own process, where neither the page policy nor the rules above apply.
final class OfflineBridgeGate: NSObject, WKScriptMessageHandler {
    static let handlerName = "bridge"
    private static let allowed: [String: Set<String>] = [
        "Console": ["log"],
        "Filesystem": ["writeFile", "getUri", "readdir", "rmdir"],
        "Share": ["share"],
    ]
    private let original: WKScriptMessageHandler

    init(original: WKScriptMessageHandler) { self.original = original }

    static func allows(_ body: Any) -> Bool {
        guard let message = body as? [String: Any], let type = message["type"] as? String else { return false }
        if type == "js.error" { return true }
        guard type == "message", let plugin = message["pluginId"] as? String, let method = message["methodName"] as? String,
              allowed[plugin]?.contains(method) == true else { return false }
        guard plugin == "Share" else { return true }
        // The share sheet fetches a preview of a web address, so only a saved file may be shared.
        let options = message["options"] as? [String: Any] ?? [:]
        guard options["files"] == nil, let raw = options["url"] as? String else { return false }
        return URL(string: raw)?.isFileURL == true
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard Self.allows(message.body) else { return }
        original.userContentController(controller, didReceive: message)
    }
}

enum OfflineGuardScript {
    /// The same file the page loads, but WebKit runs it first and in every frame.
    static func load() -> WKUserScript? {
        guard let url = Bundle.main.url(forResource: "offline-guard", withExtension: "js", subdirectory: "public"),
              let source = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false)
    }
}

/// Opens the app only once the network rules are ready.
struct OfflineAppView: View {
    @State private var rules: WKContentRuleList?
    @State private var failed = false

    var body: some View {
        Group {
            if let rules {
                OfflineCapacitorView(rules: rules).ignoresSafeArea()
            } else if failed {
                Text("Songseal could not switch on its network block, so it did not open. Free some storage, then close and reopen the app.")
                    .multilineTextAlignment(.center)
                    .padding()
            } else {
                Color(uiColor: .systemBackground).ignoresSafeArea()
            }
        }
        .task {
            guard rules == nil else { return }
            rules = await OfflineContentRules.compile()
            failed = rules == nil
        }
    }
}
