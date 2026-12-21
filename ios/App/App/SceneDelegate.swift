import SwiftUI
import Capacitor
import UIKit
import WebKit
class SceneDelegate: UIResponder, UIWindowSceneDelegate {}
@main
struct SongsealApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    var body: some Scene {
        WindowGroup {
            OfflineCapacitorView()
                .ignoresSafeArea()
                .onOpenURL { SceneDelegateProxy.shared.handle(openURL: $0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { SceneDelegateProxy.shared.handle(userActivity: $0) }
        }
    }
}
final class SecuredBridgeController: CAPBridgeViewController {
    private let gate = OfflineNavigationGate()
    private let popupGate = OfflinePopupGate()
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        guard let webView = webView, let original = webView.navigationDelegate else {
            preconditionFailure("Missing Capacitor navigation delegate")
        }
        gate.original = original
        webView.navigationDelegate = gate
        popupGate.original = webView.uiDelegate
        webView.uiDelegate = popupGate
    }
}
final class OfflinePopupGate: NSObject, WKUIDelegate {
    var original: WKUIDelegate?
    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || (original?.responds(to: selector) ?? false)
    }
    override func forwardingTarget(for selector: Selector!) -> Any? {
        if original?.responds(to: selector) == true { return original }
        return super.forwardingTarget(for: selector)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        return nil
    }
}
final class OfflineNavigationGate: NSObject, WKNavigationDelegate {
    var original: WKNavigationDelegate?
    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || (original?.responds(to: selector) ?? false)
    }
    override func forwardingTarget(for selector: Selector!) -> Any? {
        if original?.responds(to: selector) == true { return original }
        return super.forwardingTarget(for: selector)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame != nil, let url = action.request.url, OfflineWebViewNavigation.isAllowedOfflineUrl(url.absoluteString),
              let original = original else {
            decisionHandler(.cancel)
            return
        }
        if original.webView?(webView, decidePolicyFor: action, decisionHandler: decisionHandler) == nil {
            decisionHandler(.cancel)
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, preferences: WKWebpagePreferences, decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void) {
        guard action.targetFrame != nil, let url = action.request.url,
              OfflineWebViewNavigation.isAllowedOfflineUrl(url.absoluteString),
              let original = original else {
            decisionHandler(.cancel, preferences)
            return
        }
        if original.webView?(webView, decidePolicyFor: action, preferences: preferences, decisionHandler: decisionHandler) != nil {
            return
        }
        self.webView(webView, decidePolicyFor: action) { policy in decisionHandler(policy, preferences) }
    }
}
struct OfflineCapacitorView: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> CAPBridgeViewController {
        SecuredBridgeController()
    }
    func updateUIViewController(_ controller: CAPBridgeViewController, context: Context) {}
}
