import SwiftUI
import UIKit
import WebKit

/// Rules WebKit applies to every load in the web view. Unlike the page's own policy they also cover
/// preconnect and name lookup hints.
/// The last two rules close the addresses where Capacitor serves any file the app can read. A script
/// there would run as a worker without the page's policy. Bundled files need no encoded characters,
/// so an encoded address can only be an attempt to slip past the rule before it.
enum OfflineContentRules {
    static let source = """
    [{"trigger": {"url-filter": "^https?:"}, "action": {"type": "block"}},
     {"trigger": {"url-filter": "^wss?:"}, "action": {"type": "block"}},
     {"trigger": {"url-filter": "^capacitor:[^?#]*/_capacitor_"}, "action": {"type": "block"}},
     {"trigger": {"url-filter": "^capacitor:[^?#]*%"}, "action": {"type": "block"}}]
    """

    @MainActor
    static func compile() async -> WKContentRuleList? {
        try? await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: "songseal-offline", encodedContentRuleList: source)
    }
}

/// Sends the page's own policy with every file of the app.
/// A worker script takes its policy from its own response, not from the page. Without one, code in a
/// worker could open a WebTransport connection, which the rules above do not cover.
enum OfflineResponsePolicy {
    static let value = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'"
}

/// Puts the policy handler in front of the one Capacitor registers for the app's files.
final class OfflineWebViewConfiguration: WKWebViewConfiguration {
    override func setURLSchemeHandler(_ handler: WKURLSchemeHandler?, forURLScheme scheme: String) {
        super.setURLSchemeHandler(handler.map { OfflineSchemeHandler(original: $0) }, forURLScheme: scheme)
    }

    /// Capacitor's settings, in a configuration that adds the policy.
    convenience init(like base: WKWebViewConfiguration) {
        self.init()
        websiteDataStore = base.websiteDataStore
        preferences = base.preferences
        defaultWebpagePreferences = base.defaultWebpagePreferences
        applicationNameForUserAgent = base.applicationNameForUserAgent
        allowsInlineMediaPlayback = base.allowsInlineMediaPlayback
        allowsAirPlayForMediaPlayback = base.allowsAirPlayForMediaPlayback
        suppressesIncrementalRendering = base.suppressesIncrementalRendering
        mediaTypesRequiringUserActionForPlayback = base.mediaTypesRequiringUserActionForPlayback
        limitsNavigationsToAppBoundDomains = base.limitsNavigationsToAppBoundDomains
    }
}

final class OfflineSchemeHandler: NSObject, WKURLSchemeHandler {
    private let original: WKURLSchemeHandler

    init(original: WKURLSchemeHandler) { self.original = original }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        // Capacitor's addresses for stored files and its web proxy. The rules above block them first.
        if task.request.url?.path.contains("/_capacitor_") != false {
            return task.didFailWithError(URLError(.unsupportedURL))
        }
        original.webView(webView, start: PolicyTask(original: task))
    }

    /// Capacitor answers a file request before it returns, so there is nothing left to stop.
    /// Only its proxy answers later, and that is refused above.
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

private final class PolicyTask: NSObject, WKURLSchemeTask {
    private let original: WKURLSchemeTask

    init(original: WKURLSchemeTask) { self.original = original }

    var request: URLRequest { original.request }

    func didReceive(_ response: URLResponse) {
        guard let url = response.url else { return original.didFailWithError(URLError(.badServerResponse)) }
        let http = response as? HTTPURLResponse
        var headers = http?.allHeaderFields as? [String: String] ?? [:]
        if headers["Content-Type"] == nil { headers["Content-Type"] = response.mimeType }
        // Two policies joined by a comma both apply.
        headers["Content-Security-Policy"] = [headers["Content-Security-Policy"], OfflineResponsePolicy.value].compactMap { $0 }.joined(separator: ", ")
        guard let answer = HTTPURLResponse(url: url, statusCode: http?.statusCode ?? 200, httpVersion: nil, headerFields: headers) else {
            return original.didFailWithError(URLError(.badServerResponse))
        }
        original.didReceive(answer)
    }

    func didReceive(_ data: Data) { original.didReceive(data) }
    func didFinish() { original.didFinish() }
    func didFailWithError(_ error: Error) { original.didFailWithError(error) }
}

/// The only native calls the page may make.
/// Capacitor adds an HTTP client, and its file plugin a downloader. Both use the network from the
/// app's own process, where neither the page policy nor the rules above apply.
final class OfflineBridgeGate: NSObject, WKScriptMessageHandler {
    static let handlerName = "bridge"
    private static let allowed: [String: Set<String>] = [
        "Console": ["log"],
        "Filesystem": ["writeFile", "appendFile", "getUri", "readdir", "rmdir"],
        "Share": ["share"],
    ]
    private let original: WKScriptMessageHandler

    init(original: WKScriptMessageHandler) { self.original = original }

    static func allows(_ body: Any) -> Bool {
        guard let message = body as? [String: Any], let type = message["type"] as? String else { return false }
        if type == "js.error" { return true }
        guard type == "message", let plugin = message["pluginId"] as? String, let method = message["methodName"] as? String,
              allowed[plugin]?.contains(method) == true else { return false }
        let options = message["options"] as? [String: Any] ?? [:]
        switch plugin {
        case "Filesystem": return isExport(options)
        case "Share": return isFileShare(options)
        default: return true
        }
    }

    /// The app only keeps files here while they are being shared.
    private static func isExport(_ options: [String: Any]) -> Bool {
        guard options["directory"] as? String == "CACHE", let path = options["path"] as? String else { return false }
        let parts = path.components(separatedBy: "/")
        return parts.first == "exports" && !parts.contains("..")
    }

    /// The share sheet can fetch a preview of a web address, so only a file goes out, with no link beside it.
    private static func isFileShare(_ options: [String: Any]) -> Bool {
        guard options["files"] == nil, let raw = options["url"] as? String, URL(string: raw)?.isFileURL == true else { return false }
        guard let text = options["text"] as? String else { return options["text"] == nil }
        guard let links = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return false }
        return links.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) == nil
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
