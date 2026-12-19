import Foundation
import WebKit

enum OfflineWebViewNavigation {
    static func isAllowedOfflineUrl(_ raw: String) -> Bool {
        if raw == "about:blank" {
            return true
        }
        if raw.hasPrefix("data:") || raw.hasPrefix("blob:") || raw.hasPrefix("file:") {
            return true
        }
        guard let url = URL(string: raw), let scheme = url.scheme?.lowercased() else {
            return false
        }
        if scheme == "capacitor" {
            return true
        }
        if scheme == "https" {
            let host = (url.host ?? "").lowercased()
            return host == "localhost" || host == "127.0.0.1"
        }
        return false
    }
}

final class OfflineCapWebViewNavigationDelegate: NSObject, WKNavigationDelegate {
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url?.absoluteString else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(OfflineWebViewNavigation.isAllowedOfflineUrl(url) ? .allow : .cancel)
    }
}