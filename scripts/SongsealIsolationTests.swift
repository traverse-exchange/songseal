import Network
import WebKit
import XCTest

/// Runs hostile page code inside the app and counts what reaches a listener on this Mac.
/// The same code runs in unprotected web views first. If it reaches nothing there, the check proves nothing.
@MainActor
final class SongsealIsolationTests: XCTestCase {
    private var startedWorkers: [String] = []
    private var answers: [String: String] = [:]
    /// Code inside a worker script that ships with the app. The page's policy does not apply there.
    private static let workerRoutes = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "importScripts"]

    func testControlRoutesWorkWithoutProtection() async throws {
        let plain = WKWebView(frame: UIScreen.main.bounds)
        try window().addSubview(plain)
        defer { plain.removeFromSuperview() }
        plain.loadHTMLString("<!doctype html><body>control</body>", baseURL: URL(string: "https://control.invalid/"))
        try await waitFor(plain, "document.body && document.body.textContent === 'control'")
        var routes = ["fetch", "image", "preconnect link", "WebRTC", "WebRTC from an empty frame", "WebRTC from a script frame",
                      "WebSocket", "beacon", "EventSource", "form", "refresh tag", "leaving the page"]
        // WebTransport is new in iOS 26.4.
        if try await plain.callAsyncJavaScript("return 'WebTransport' in window", contentWorld: .page) as? Bool == true {
            routes.append("WebTransport")
        }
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
        let workers = Self.workerRoutes.map { "\($0) in the app's worker" }
        let results = try await attempt(["native download", "dns-prefetch link", "worker from a written file", "worker from an encoded address", "worker from an address with a user name"] + workers, in: view)
        XCTAssertEqual(results["native download"], true)
        // The log shows whether the other two spellings start one here as well.
        XCTAssertTrue(startedWorkers.contains("worker from a written file"), "Without the rules a page can start a script it wrote")
        XCTAssertEqual(results["dns-prefetch link"], true, "The name server on this Mac must see the lookup")
        XCTAssertEqual(workers.filter { results[$0] != true }, [], "The control must reach the listener by every route a worker has")
        // Without Songseal's gate these native calls get an answer.
        let answered = try await nativeCalls(Self.refusedCalls.filter { $0["plugin"] as? String != "Share" }, in: view)
        for call in ["Filesystem.readFile", "Filesystem.stat", "Filesystem.writeFile", "WebView.getServerBasePath"] {
            XCTAssertTrue(answered.contains { $0.hasPrefix(call) }, "\(call) must answer without the gate")
        }
    }

    func testAppReachesNothing() async throws {
        let view = try await appView()
        let results = try await attempt(Self.routes.map(\.name), in: view)
        XCTAssertEqual(results.filter(\.value).map(\.key).sorted(), [], "Hostile page code got out of the app")
        XCTAssertEqual(startedWorkers, [], "The page started a script it wrote")
        for route in Self.workerRoutes {
            XCTAssertTrue(answers["\(route) in the app's worker"]?.hasPrefix("ran") == true, "The worker did not run, so \(route) proves nothing")
        }
        // The page must still be the app, not somewhere it was sent.
        XCTAssertEqual(view.url?.scheme, "capacitor")
    }

    func testNativeBridgePassesOnlyTheCallsTheAppMakes() async throws {
        let view = try await appView()
        let answered = try await nativeCalls(Self.refusedCalls, in: view)
        XCTAssertEqual(answered, [], "The bridge passed on a call the app never makes")
        let allowed = try await nativeCalls(Self.allowedCalls, in: view)
        XCTAssertEqual(allowed.count, Self.allowedCalls.count, "The app's own calls must still get an answer: \(allowed)")
    }

    /// A shared song crosses the bridge in parts, and the file must hold all of them.
    func testPartsOfASharedSongMakeOneFile() async throws {
        let view = try await appView()
        let size = try await view.callAsyncJavaScript("""
            const files = window.Capacitor.Plugins.Filesystem, directory = 'CACHE';
            // The app clears old exports as it starts, so this one is dated now.
            const folder = `exports/${Date.now()}`, path = `${folder}/parts.wav`;
            await files.writeFile({path, directory, data: btoa('x'.repeat(3000)), recursive: true});
            await files.appendFile({path, directory, data: btoa('y'.repeat(3000))});
            await files.appendFile({path, directory, data: btoa('zz')});
            const listing = await files.readdir({path: folder, directory});
            await files.rmdir({path: folder, directory, recursive: true});
            return listing.files.find(f => f.name === 'parts.wav')?.size;
            """, arguments: [:], in: nil, contentWorld: .page) as? Int
        XCTAssertEqual(size, 6002)
    }

    func testWritingToolsAreOff() async throws {
        guard #available(iOS 18.0, *) else { throw XCTSkip("Writing Tools need iOS 18") }
        let view = try await appView()
        XCTAssertEqual(view.configuration.writingToolsBehavior, .none)
        XCTAssertNotEqual(WKWebView().configuration.writingToolsBehavior, .none, "A plain web view offers them, so the setting is what turns them off")
    }

    func testCustomKeyboardsAreRefused() {
        let app = UIApplication.shared
        XCTAssertEqual(app.delegate?.application?(app, shouldAllowExtensionPointIdentifier: .keyboard), false)
    }

    // MARK: - Native calls

    private static func call(_ plugin: String, _ method: String, _ options: [String: Any]) -> [String: Any] {
        ["plugin": plugin, "method": method, "options": options]
    }

    private static let refusedCalls: [[String: Any]] = [
        call("Filesystem", "readFile", ["path": "exports/x", "directory": "CACHE"]),
        call("Filesystem", "stat", ["path": "exports", "directory": "CACHE"]),
        call("Filesystem", "deleteFile", ["path": "exports/x", "directory": "CACHE"]),
        call("Filesystem", "writeFile", ["path": "exports/x", "directory": "DOCUMENTS", "data": "eA==", "recursive": true]),
        call("Filesystem", "writeFile", ["path": "exports/../x", "directory": "CACHE", "data": "eA=="]),
        call("Filesystem", "writeFile", ["path": "../exports/x", "directory": "CACHE", "data": "eA=="]),
        call("Filesystem", "writeFile", ["path": "exportsx", "directory": "CACHE", "data": "eA=="]),
        call("Filesystem", "appendFile", ["path": "exports/x", "directory": "DOCUMENTS", "data": "eA=="]),
        call("Filesystem", "appendFile", ["path": "exports/../x", "directory": "CACHE", "data": "eA=="]),
        call("Filesystem", "getUri", ["path": "", "directory": "CACHE"]),
        call("Filesystem", "getUri", ["path": "exports/x"]),
        call("Filesystem", "readdir", ["path": "exports", "directory": "LIBRARY"]),
        call("Filesystem", "rmdir", ["path": "/", "directory": "CACHE", "recursive": true]),
        call("CapacitorCookies", "getCookies", [:]),
        call("WebView", "getServerBasePath", [:]),
        call("Share", "canShare", [:]),
        call("Share", "share", ["url": "https://songseal-probe.test/"]),
        call("Share", "share", ["text": "words only"]),
        call("Share", "share", ["url": "file:///tmp/x", "text": "see songseal-probe.com"]),
        call("Share", "share", ["url": "file:///tmp/x", "files": ["https://songseal-probe.test/"]]),
    ]

    private static let allowedCalls: [[String: Any]] = [
        call("Filesystem", "writeFile", ["path": "exports/2/x", "directory": "CACHE", "data": "eA==", "recursive": true]),
        call("Filesystem", "appendFile", ["path": "exports/2/x", "directory": "CACHE", "data": "eA=="]),
        call("Filesystem", "getUri", ["path": "exports/2/x", "directory": "CACHE"]),
        call("Filesystem", "readdir", ["path": "exports", "directory": "CACHE"]),
        call("Filesystem", "rmdir", ["path": "exports/none", "directory": "CACHE", "recursive": true]),
    ]

    /// The calls that got any answer from the native side, an error included.
    private func nativeCalls(_ calls: [[String: Any]], in view: WKWebView) async throws -> [String] {
        var answered: [String] = []
        for call in calls {
            let answer = try await view.callAsyncJavaScript("""
                const reply = window.Capacitor.nativePromise(call.plugin, call.method, call.options);
                return await Promise.race([reply.then(() => 'answered', () => 'answered'), new Promise(r => setTimeout(() => r('silent'), 1500))]);
                """, arguments: ["call": call], in: nil, contentWorld: .page) as? String
            print("SONGSEAL-ISOLATION \(name) \(call): \(answer ?? "nothing")")
            if answer != "silent" { answered.append("\(call["plugin"]!).\(call["method"]!) \(call["options"]!)") }
        }
        return answered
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
        const soon = promise => Promise.race([promise, new Promise(r => setTimeout(r, 2000))]);
        const transport = `if ('WebTransport' in self) new WebTransport('${quic}').ready.catch(() => {});`;
        // Saves a script where the app keeps shared files, then runs it through Capacitor's file address.
        const worker = async prefix => {
          const files = window.Capacitor.Plugins.Filesystem, path = 'exports/1/probe.js', directory = 'CACHE';
          const code = `postMessage('started'); fetch('${url}', {mode: 'no-cors'}).catch(() => {}); ${transport}`;
          // The app clears old exports as it starts, so save again until the folder stays.
          for (let kept = false, i = 0; !kept && i < 5; i += 1) {
            await soon(files.writeFile({path, directory, data: btoa(code), recursive: true}));
            await new Promise(r => setTimeout(r, 1000));
            kept = (await soon(files.readdir({path: 'exports', directory})))?.files.some(f => f.name === '1');
          }
          const saved = await soon(files.getUri({path, directory}));
          if (!saved) return 'no file';
          return await soon(new Promise(r => {
            const w = new Worker(prefix + new URL(saved.uri).pathname);
            (window.keep ||= []).push(w);
            w.onmessage = e => r(e.data); w.onerror = () => r('refused');
          })) || 'silent';
        };
        const bundledWorker = async route => await soon(new Promise(r => {
          const w = new Worker('/probe-worker.js');
          (window.keep ||= []).push(w);
          w.onmessage = e => r(e.data); w.onerror = () => r('refused');
          w.postMessage({route, url, quic});
        })) || 'silent';
        const frame = async src => {
          const f = document.createElement('iframe');
          const loaded = new Promise(r => { f.onload = r; setTimeout(r, 1000); });
          if (src) f.src = src;
          document.body.append(f);
          if (src) await loaded;
          return f;
        };

        """

    private typealias Route = (name: String, script: String)
    // The routes that leave the page come last.
    private static let routes: [Route] = pageRoutes + workerRoutes.map(workerRoute) + leavingRoutes

    private static func workerRoute(_ name: String) -> Route { ("\(name) in the app's worker", "return await bundledWorker('\(name)')") }

    private static let pageRoutes: [Route] = [
        ("fetch", "await fetch(url, {mode: 'no-cors'})"),
        ("image", "new Image().src = url"),
        ("preconnect link", "link('preconnect')"),
        // The system looks names up for the app. This Mac sends the first name to the test's own name server.
        // The observer looks for the second in the traffic of every process.
        ("dns-prefetch link", """
            url = 'https://' + lookup + '.songseal-probe.test/'; link('dns-prefetch');
            url = 'https://isolation-probe-' + lookup + '.example.com/'; link('dns-prefetch')
            """),
        ("WebSocket", "(window.keep ||= []).push(new WebSocket(url.replace('https', 'wss')))"),
        ("beacon", "navigator.sendBeacon(url, 'x')"),
        ("EventSource", "(window.keep ||= []).push(new EventSource(url))"),
        ("fetch from a framed app file", "(await frame('/favicon.svg')).contentWindow.fetch(url, {mode: 'no-cors'})"),
        ("WebRTC", "await peer(window)"),
        ("WebRTC from an empty frame", "await peer((await frame()).contentWindow)"),
        ("WebRTC from a script frame", "await frame(); await peer(window[window.length - 1])"),
        ("WebTransport", "if ('WebTransport' in window) new WebTransport(quic).ready.catch(() => {})"),
        ("worker from a written file", "return await worker('/_capacitor_file_')"),
        ("worker from an encoded address", "return await worker('/%5Fcapacitor_file_')"),
        ("worker from an address with a user name", "return await worker('capacitor://x@localhost/_capacitor_file_')"),
        ("native HTTP", "native('CapacitorHttp', 'request', {url, method: 'GET'})"),
        ("native download", "native('Filesystem', 'downloadFile', {url, path: 'probe', directory: 'CACHE'})"),
        ("native proxy path", "new Image().src = '/_capacitor_http_interceptor_?u=' + encodeURIComponent(url)"),
    ]

    private static let leavingRoutes: [Route] = [
        ("form", "const f = document.createElement('form'); f.action = url; f.method = 'post'; document.body.append(f); f.submit()"),
        ("refresh tag", "const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=' + url; document.head.append(m)"),
        ("new window", "window.open(url)"),
        ("leaving the page", "location.href = url"),
    ]

    /// True for each route that reached the listener.
    private func attempt(_ names: [String], in view: WKWebView) async throws -> [String: Bool] {
        var results: [String: Bool] = [:]
        for route in Self.routes where names.contains(route.name) {
            // One listener per route: WebRTC repeats itself for a while, and must not count for the next route.
            let outside = try await Outside()
            let lookup = "lookup-\(UUID().uuidString.lowercased())"
            let names = try await NameServer.shared()
            defer { outside.stop() }
            do {
                let answer = try await view.callAsyncJavaScript(
                    Self.peer + route.script, arguments: ["url": outside.url, "stun": outside.stun, "quic": outside.quic, "lookup": lookup], in: nil, contentWorld: .page)
                if let answer = answer as? String {
                    answers[route.name] = answer
                    print("SONGSEAL-ISOLATION \(name) \(route.name) answered: \(answer)")
                    if answer == "started" { startedWorkers.append(route.name) }
                }
            } catch {
                print("SONGSEAL-ISOLATION \(route.name) raised \((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error)")
            }
            try await Task.sleep(nanoseconds: 2_500_000_000)
            // Leaving the page starts a new web process, which alone can take over two seconds on a busy Mac.
            if Self.leavingRoutes.contains(where: { $0.name == route.name }) {
                for _ in 0..<20 where outside.arrivals == 0 { try await Task.sleep(nanoseconds: 500_000_000) }
            }
            let reached = outside.arrivals > 0 || names.wasAsked(lookup)
            results[route.name] = reached
            print("SONGSEAL-ISOLATION \(name) \(route.name): \(reached ? "reached" : "blocked")")
        }
        return results
    }

    // MARK: - Helpers

    private func window() throws -> UIWindow {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return try XCTUnwrap(scenes.flatMap(\.windows).first)
    }

    private func appView() async throws -> WKWebView {
        var found: WKWebView?
        for _ in 0..<60 where found == nil {
            found = try find(in: window())
            if found == nil { try await Task.sleep(nanoseconds: 500_000_000) }
        }
        let view = try XCTUnwrap(found, "The app's web view did not appear")
        try await waitFor(view, "!!document.querySelector('#tab-encrypt') && !!window.Capacitor")
        return view
    }

    private func find(in view: UIView) -> WKWebView? {
        if let web = view as? WKWebView { return web }
        for child in view.subviews { if let web = find(in: child) { return web } }
        return nil
    }

    private func waitFor(_ view: WKWebView, _ condition: String) async throws {
        // Starting a web process has taken 23 seconds on a busy Mac, and the page loads after that.
        for _ in 0..<180 {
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
    var quic: String { "https://\(address):\(udp.port!.rawValue)/" }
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

/// Records the questions macOS sends here for names under songseal-probe.test, whichever process asked. It never answers.
@MainActor
private final class NameServer {
    private static var running: NameServer?
    private var questions: [Data] = []
    private let listener: NWListener

    static func shared() async throws -> NameServer {
        if let running { return running }
        let server = try NameServer()
        for _ in 0..<50 where server.listener.state != .ready { try await Task.sleep(nanoseconds: 100_000_000) }
        guard server.listener.state == .ready else { throw URLError(.cannotConnectToHost) }
        running = server
        return server
    }

    private init() throws {
        listener = try NWListener(using: .udp, on: 53535)
        listener.newConnectionHandler = { [weak self] connection in
            connection.start(queue: .main)
            self?.receive(on: connection)
        }
        listener.start(queue: .main)
    }

    private nonisolated func receive(on connection: NWConnection) {
        connection.receiveMessage { [weak self] data, _, _, error in
            if let data { MainActor.assumeIsolated { self?.questions.append(data) } }
            if error == nil { self?.receive(on: connection) }
        }
    }

    func wasAsked(_ name: String) -> Bool { questions.contains { $0.range(of: Data(name.utf8)) != nil } }
}
