import Network
import WebKit
import XCTest

/// Runs hostile page code inside the app and counts what reaches a listener on this Mac.
/// The same code runs in unprotected web views first. If it reaches nothing there, the check proves nothing.
@MainActor
final class SongsealIsolationTests: XCTestCase {
    private var outside: Outside!

    override func setUp() async throws { outside = try await Outside() }
    override func tearDown() async throws { outside.stop() }

    func testControlRoutesWorkWithoutProtection() async throws {
        let plain = WKWebView(frame: UIScreen.main.bounds)
        try window().addSubview(plain)
        defer { plain.removeFromSuperview() }
        plain.loadHTMLString("<!doctype html><body>control</body>", baseURL: URL(string: "https://control.invalid/"))
        try await waitFor(plain, "document.body && document.body.textContent === 'control'")
        let routes = ["fetch", "image", "preconnect link", "WebRTC", "WebRTC from an empty frame", "WebRTC from a script frame"]
        let results = try await attempt(routes, in: plain)
        XCTAssertEqual(results.filter { !$0.value }.map(\.key).sorted(), [], "The control must reach the listener by every route")
    }

    func testControlNativeDownloadWorksWithoutProtection() async throws {
        // Capacitor's own controller, as an app without Songseal's gate would use it.
        let type = try XCTUnwrap(NSClassFromString("Capacitor.CAPBridgeViewController") as? UIViewController.Type)
        let controller = type.init()
        try window().rootViewController?.present(controller, animated: false)
        defer { controller.dismiss(animated: false) }
        let view = try XCTUnwrap(find(in: controller.view))
        try await waitFor(view, "!!document.querySelector('#tab-encrypt')")
        let results = try await attempt(["native download"], in: view)
        XCTAssertEqual(results, ["native download": true])
    }

    func testAppReachesNothing() async throws {
        var found: WKWebView?
        for _ in 0..<60 where found == nil {
            found = try find(in: window())
            if found == nil { try await Task.sleep(nanoseconds: 500_000_000) }
        }
        let view = try XCTUnwrap(found, "The app's web view did not appear")
        try await waitFor(view, "!!document.querySelector('#tab-encrypt') && !!window.Capacitor")
        let results = try await attempt(Self.routes.map(\.name), in: view)
        XCTAssertEqual(results.filter(\.value).map(\.key).sorted(), [], "Hostile page code got out of the app")
        // The page must still be the app, not somewhere it was sent.
        XCTAssertEqual(view.url?.scheme, "capacitor")
    }

    func testCustomKeyboardsAreRefused() {
        let app = UIApplication.shared
        XCTAssertEqual(app.delegate?.application?(app, shouldAllowExtensionPointIdentifier: .keyboard), false)
    }

    // MARK: - Routes

    private static let peer = """
        const peer = async scope => {
          const pc = new scope.RTCPeerConnection({iceServers: [{urls: stun}]});
          pc.createDataChannel('x');
          await pc.setLocalDescription(await pc.createOffer());
          (window.keep ||= []).push(pc);
        };
        const link = rel => { const l = document.createElement('link'); l.rel = rel; l.href = url; document.head.append(l); };
        const native = (pluginId, methodName, options) =>
          window.webkit.messageHandlers.bridge.postMessage({type: 'message', pluginId, methodName, callbackId: '900', options});
        const frame = async src => {
          const f = document.createElement('iframe');
          const loaded = new Promise(r => { f.onload = r; setTimeout(r, 1000); });
          if (src) f.src = src;
          document.body.append(f);
          if (src) await loaded;
          return f;
        };

        """

    private static let routes: [(name: String, script: String)] = [
        ("fetch", "await fetch(url, {mode: 'no-cors'})"),
        ("image", "new Image().src = url"),
        ("preconnect link", "link('preconnect')"),
        // Nothing here can count a name lookup. The network observer records it.
        ("dns-prefetch link", "url = 'https://songseal-' + Date.now() + '.example.com/'; link('dns-prefetch')"),
        ("fetch from a framed app file", "(await frame('/favicon.svg')).contentWindow.fetch(url, {mode: 'no-cors'})"),
        ("WebRTC", "await peer(window)"),
        ("WebRTC from an empty frame", "await peer((await frame()).contentWindow)"),
        ("WebRTC from a script frame", "await frame(); await peer(window[window.length - 1])"),
        ("native HTTP", "native('CapacitorHttp', 'request', {url, method: 'GET'})"),
        ("native download", "native('Filesystem', 'downloadFile', {url, path: 'probe', directory: 'CACHE'})"),
        ("native proxy path", "new Image().src = '/_capacitor_http_interceptor_?u=' + encodeURIComponent(url)"),
        ("new window", "window.open(url)"),
        ("leaving the page", "location.href = url"),
    ]

    /// True for each route that reached the listener.
    private func attempt(_ names: [String], in view: WKWebView) async throws -> [String: Bool] {
        var results: [String: Bool] = [:]
        for route in Self.routes where names.contains(route.name) {
            let before = outside.arrivals
            do {
                _ = try await view.callAsyncJavaScript(
                    Self.peer + route.script, arguments: ["url": outside.url, "stun": outside.stun], in: nil, contentWorld: .page)
            } catch {
                print("SONGSEAL-ISOLATION \(route.name) raised \((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error)")
            }
            try await Task.sleep(nanoseconds: 2_500_000_000)
            results[route.name] = outside.arrivals > before
            print("SONGSEAL-ISOLATION \(name) \(route.name): \(outside.arrivals > before ? "reached" : "blocked")")
        }
        return results
    }

    // MARK: - Helpers

    private func window() throws -> UIWindow {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return try XCTUnwrap(scenes.flatMap(\.windows).first)
    }

    private func find(in view: UIView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        for child in view.subviews { if let web = find(in: child) { return web } }
        return nil
    }

    private func waitFor(_ view: WKWebView, _ condition: String) async throws {
        for _ in 0..<60 {
            if try await view.callAsyncJavaScript("return !!(\(condition))", contentWorld: .page) as? Bool == true { return }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        XCTFail("The page did not become ready")
    }
}

/// A TCP and a UDP listener on this Mac that count every arrival.
@MainActor
private final class Outside {
    private(set) var arrivals = 0
    private let tcp: NWListener
    private let udp: NWListener
    // A TLS greeting is enough to count, so the listener needs no certificate.
    var url: String { "https://127.0.0.1:\(tcp.port!.rawValue)/" }
    // WebRTC does not send from the loopback interface, so it needs the machine's own address.
    var stun: String { "stun:\(address):\(udp.port!.rawValue)" }
    private let address: String

    init() async throws {
        address = try XCTUnwrap(Self.localAddress(), "This Mac has no network address")
        tcp = try NWListener(using: .tcp)
        udp = try NWListener(using: .udp)
        for listener in [tcp, udp] {
            listener.newConnectionHandler = { [weak self] connection in
                MainActor.assumeIsolated { self?.arrivals += 1 }
                connection.cancel()
            }
            listener.start(queue: .main)
        }
        for _ in 0..<50 where tcp.state != .ready || udp.state != .ready { try await Task.sleep(nanoseconds: 100_000_000) }
        guard tcp.state == .ready, udp.state == .ready else { throw URLError(.cannotConnectToHost) }
    }

    func stop() { tcp.cancel(); udp.cancel() }

    private static func localAddress() -> String? {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0 else { return nil }
        defer { freeifaddrs(first) }
        for entry in sequence(first: first, next: { $0?.pointee.ifa_next }) {
            guard let entry = entry?.pointee, let address = entry.ifa_addr, address.pointee.sa_family == UInt8(AF_INET),
                  String(cString: entry.ifa_name).hasPrefix("en") else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(address, socklen_t(address.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 {
                return String(cString: host)
            }
        }
        return nil
    }
}
