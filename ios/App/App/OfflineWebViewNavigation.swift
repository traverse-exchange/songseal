import Foundation
import WebKit

enum OfflineWebViewNavigation {
    static func isAllowedOfflineUrl(_ raw: String) -> Bool {
        guard let url = URLComponents(string: raw),
              url.scheme?.lowercased() == "capacitor",
              url.host?.lowercased() == "localhost",
              url.user == nil, url.password == nil, url.port == nil else {
            return false
        }
        return true
    }
}

final class OfflineCapWebViewNavigationDelegate: NSObject, WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let raw = action.request.url?.absoluteString else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(OfflineWebViewNavigation.isAllowedOfflineUrl(raw) ? .allow : .cancel)
    }
}
