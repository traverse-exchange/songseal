# Offline runtime qualification

A test result applies only to the recorded commit, built artifact, operating system, and exercised paths. No platform inherits another platform's result. The release gate remains open until the final artifact matrix and independent evidence review are complete.

## Application boundaries

The desktop only navigates to its bundled entry point, loads file resources within dist, rejects remote file authorities, denies pop-ups, and disables spellchecking before the first window. Android installs a native guard while Capacitor constructs its bridge, before the initial load, and disables WebView network loading. Its resource interceptor serves bundled localhost assets. iOS wraps the original Capacitor delegates before initial loading, restricts navigation to capacitor://localhost, and denies new windows. It opens the page only after WebKit has loaded rules that block every web address, and passes on only the native calls the app makes. CSP prohibits outbound renderer connections and uses bundled fonts and scripts.

These boundaries do not establish process-wide isolation by themselves. Native frameworks and operating-system services need separate observation. Explicit user exports/sharing cross a documented boundary.

## Linux observation

Use the committed dependency tree, build a packaged application, and run scripts/runtime-smoke.mjs through scripts/trace-electron.sh. The collector traces exec and all descendants, including networking, descriptor duplication/closure, writes, and process lifecycle. strace -yy obtains live socket descriptor metadata, so connected Unix IPC is distinguished from internet sockets without inferring a destination from an inode or descriptor count. Raw traces and classification reports are retained.

Run the synthetic positive control through the same collector before the application. Unknown destinations, unsupported asynchronous I/O, incomplete traces, and non-loopback destinations fail the gate, including failed external connection attempts. A call cut short when its process exits is judged by the descriptor and address recorded on entry. If a thread dies while strace holds it at the start of a call, the kernel skips the call and strace may print no name or unusable arguments. The kernel observer counts the outbound calls that actually ran in each thread; such a record is accepted only when that count matches the calls strace recorded in full. The Chromium sandbox must stay enabled. If the tracer cannot observe the sandboxed application, qualification fails; do not add --no-sandbox.

The classifier is exercised with synthetic connected sockets, DNS/UDP attempts, IPv6, unknown descriptors, and incomplete traces. Its result remains bounded by the runtime and instrumentation. Local IPC can ask an OS service to act; process tracing alone does not establish the behavior of every external service. Preserve the earlier unresolved Linux audit captures as superseded evidence.

## Windows, macOS and iPhone simulator observation

scripts/observe-native-network.py runs a command while the operating system records which process uses the network. It fails on any outside connection, attempt or name lookup by the named application.

- Windows: Filtering Platform audit events (allowed and blocked connections), process creation events, and the DNS client log.
- macOS and the iPhone simulator: tcpdump on every interface, with the kernel's own label for the process behind each packet. For the simulator this includes WebKit's separate processes.

Before the application runs, a control process makes known local and outside connections and a name lookup. If any of them is missing from the record, or packets were dropped, the check fails. An unreadable capture line about the application also fails the check. Until December 2026 this only worked for programs with Songseal in their name, so earlier iPhone runs could have skipped such a line without saying so. In the first run with the fix, the only unreadable lines were four ARP messages, which name no program. Work that the application asks a system service to do is recorded under that service's name, in a separate list that does not affect the result. The iPhone check is stricter: it also fails if any process looks up a name that only the test used.

The first Windows run failed: the application looked up `wpad`, which is Chromium's automatic proxy search, before any page loaded. Proxy search is now turned off, and the lookup did not appear in the next run. Versions up to e059854 make this lookup.

The desktop app sends all browser traffic to a proxy at port 0 of the machine itself, where nothing can listen. This also covers WebRTC, which the page policy and request filter do not. In a local Linux trace, a page script that opened a WebRTC connection sent UDP packets to its STUN server before this change. Afterwards the only attempt was the refused connection to port 0. The app also refuses to resolve any host name, because a `dns-prefetch` link could otherwise send a name chosen by the page to the system's name server. Nothing in Songseal uses WebRTC. The iPhone and web builds have no such proxy. The section on hostile page code below says what they have instead.

## Android observation

The Android app does not request the INTERNET permission, so the system refuses connections from the app's own process. scripts/observe-android-network.py checks this on an emulator. Firewall rules count and log every packet sent off the device by the app's user ID or an isolated renderer. Name lookups go through a shared system service that only members of the `inet` group may ask, so the check confirms that the running app is not a member. The adb shell's user ID provides the positive control. It is repeated for up to a minute, because a new emulator's network is not ready at once, and the check fails if it is never seen. The same traffic sent under the app's own user ID must be refused. System services, such as Google Play services, and other apps that Songseal opens have their own user IDs and are not counted.

The first Android run failed: about two seconds after launch, the app's process opened HTTPS connections to a Google address, although every page request is blocked. Songseal's code does not make this connection, so Android's WebView component is the likely source, but that was not confirmed. Versions up to e059854 request the permission and are affected.

## Hostile page code

These checks run code in the page that tries to get out, and count what reaches a listener on the same machine. An unprotected page runs the same code first, and the check fails if a route does not work there. This control covers every web route. For iPhone it covers all but six: the framed app file, the new window, the native HTTP client, the native proxy path, and two spellings of a stored file's address, whose results are only logged.

**Web build.** `scripts/web-isolation-probe.mjs` tries 17 routes in Chromium, Firefox and Safari. With the headers in [web-headers.json](web-headers.json), nothing gets out of Chromium 158. In Firefox 161 and Safari 27.2, seven routes stay open even with them. [Platform support](PLATFORM_SUPPORT.md) lists the routes. The `Connection-Allowlist` header does most of this and needs Chromium 152 or later. Firefox and Safari have no equivalent. The headers must come with every response, error pages included, and `scripts/check-web-headers.mjs` checks a host for that.

**iPhone app.** `scripts/SongsealIsolationTests.swift` runs inside the app on the simulator, while the network observer records WebKit's processes. It tries 28 routes, six of them from inside a worker script that ships with the app. It also makes 18 native calls that the app never makes, and checks that Writing Tools are off on the live page. At commit 28e954a, on iOS 26.4, nothing arrived, none of the 18 calls got an answer, and the observer saw no network use by the app or WebKit.

Earlier versions had these gaps:

- Commit 929cf48 and before: code inside the app's own worker script got out with WebTransport. A worker takes its policy from its own file's response, and Capacitor sent none. The app now sends the policy with every file.
- Before PR 31, page code could save a script and run it from Capacitor's file address. That address is now blocked, and the test tries it in three spellings.
- Commit 99a981a: page code got out by preconnect, by WebRTC in three ways, and through Capacitor's HTTP client and file downloader. The observer also recorded a name lookup by WebKit. The results for the proxy path, new windows and leaving the page are not usable for that version, because its repeated WebRTC packets were counted against them. Each route now has its own listener.

**Desktop app.** Until PR 36, Electron granted page code any permission it asked for. In a Linux build with fake devices, page code got the microphone and camera, read the clipboard, and recorded the screen without a prompt. The app now grants only copying text and keeping its storage, and the packaged check asks for the rest on every desktop system.

Not covered: iOS versions other than the one tested, and a real iPhone. A simulator uses the Mac's network stack. No iPhone build exists to test yet.

## Required evidence

Record the commit, lockfile SHA-256, packaged executable SHA-256, tool versions, positive control, connected and disconnected runs, raw trace files, classifier output, and native UI results. Confirm first launch, typing, encrypt/save/recover, vault operations, lock/background/restore, idle, and shutdown. Run separate Windows, macOS, Android, iOS, and supported-browser observations with appropriate platform tools.

Physical-device operation, signed installation, cross-device exchange, long idle periods, storage/memory pressure, and OS network capture remain in the release matrix until observed. Simulator launch, unit tests, and screenshots are not substitutes.

## Asynchronous I/O coverage

The Linux collector also observes io_uring creation, submission and read/write handlers in the kernel. Ring references and accepted submission counts must match the syscall evidence. Read/write requests require actual regular-file identity at the kernel handler; socket operations and unknown opcodes remain rejected. Event-readiness registration (`EPOLL_CTL`, used by the bundled Node runtime) is accepted because it carries no data or address. The kernel observer must report no losses or read errors. SQPOLL and registered-ring modes remain unqualified.

A systemd notify handshake confirms attachment before app exec; bpftrace BEGIN runs before all probes are attached and is insufficient as a readiness signal. Synthetic file I/O must pass and an asynchronous loopback socket control must fail classification. Missing companion evidence never converts an unknown asynchronous call into a pass.

The observer needs bpftrace 0.24 or newer. The Ubuntu 24.04 package (0.20) refuses to start it, so CI downloads a pinned release, verifies its SHA-256, and passes it to the collector as `NETWORK_TRACE_BPFTRACE`. If the observer cannot start, the collector prints its error and stops before running the application.

Implementation references: [Linux trace events](https://github.com/torvalds/linux/blob/master/include/trace/events/io_uring.h), [operation dispatch](https://github.com/torvalds/linux/blob/master/io_uring/opdef.c), and [bpftrace lifecycle/systemd behavior](https://bpftrace.org/docs/release_024/language). The collector must be requalified when its kernel/tool dependencies change.

Build metadata records the checkout observed when the report is written. A local report alone does not prove that an existing artifact was rebuilt from that checkout. Use a clean exact-revision CI build and its logs, hashes and provenance for release evidence.