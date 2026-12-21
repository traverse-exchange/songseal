# Offline runtime qualification

A test result applies only to the recorded commit, built artifact, operating system, and exercised paths. No platform inherits another platform's result. The release gate remains open until the final artifact matrix and independent evidence review are complete.

## Application boundaries

The desktop only navigates to its bundled entry point, loads file resources within dist, rejects remote file authorities, denies pop-ups, and disables spellchecking before the first window. Android installs a native guard while Capacitor constructs its bridge, before the initial load, and disables WebView network loading. Its resource interceptor serves bundled localhost assets. iOS wraps the original Capacitor delegates before initial loading, restricts navigation to capacitor://localhost, and denies new windows. CSP prohibits outbound renderer connections and uses bundled fonts and scripts.

These boundaries do not establish process-wide isolation by themselves. Native frameworks and operating-system services need separate observation. Explicit user exports/sharing cross a documented boundary.

## Linux observation

Use the committed dependency tree, build a packaged application, and run scripts/runtime-smoke.mjs through scripts/trace-electron.sh. The collector traces exec and all descendants, including networking, descriptor duplication/closure, writes, and process lifecycle. strace -yy obtains live socket descriptor metadata, so connected Unix IPC is distinguished from internet sockets without inferring a destination from an inode or descriptor count. Raw traces and classification reports are retained.

Run the synthetic positive control through the same collector before the application. Unknown destinations, unsupported asynchronous I/O, incomplete traces, and non-loopback destinations fail the gate, including failed external connection attempts. A call cut short when its process exits is judged by the descriptor and address recorded on entry. If a thread dies while strace holds it at the start of a call, the kernel skips the call and strace may print no name or unusable arguments. The kernel observer counts the outbound calls that actually ran in each thread; such a record is accepted only when that count matches the calls strace recorded in full. The Chromium sandbox must stay enabled. If the tracer cannot observe the sandboxed application, qualification fails; do not add --no-sandbox.

The classifier is exercised with synthetic connected sockets, DNS/UDP attempts, IPv6, unknown descriptors, and incomplete traces. Its result remains bounded by the runtime and instrumentation. Local IPC can ask an OS service to act; process tracing alone does not establish the behavior of every external service. Preserve the earlier unresolved Linux audit captures as superseded evidence.

## Required evidence

Record the commit, lockfile SHA-256, packaged executable SHA-256, tool versions, positive control, connected and disconnected runs, raw trace files, classifier output, and native UI results. Confirm first launch, typing, encrypt/save/recover, vault operations, lock/background/restore, idle, and shutdown. Run separate Windows, macOS, Android, iOS, and supported-browser observations with appropriate platform tools.

Physical-device operation, signed installation, cross-device exchange, long idle periods, storage/memory pressure, and OS network capture remain in the release matrix until observed. Simulator launch, unit tests, and screenshots are not substitutes.

## Asynchronous I/O coverage

The Linux collector also observes io_uring creation, submission and read/write handlers in the kernel. Ring references and accepted submission counts must match the syscall evidence. Read/write requests require actual regular-file identity at the kernel handler; socket operations and unknown opcodes remain rejected. Event-readiness registration (`EPOLL_CTL`, used by the bundled Node runtime) is accepted because it carries no data or address. The kernel observer must report no losses or read errors. SQPOLL and registered-ring modes remain unqualified.

A systemd notify handshake confirms attachment before app exec; bpftrace BEGIN runs before all probes are attached and is insufficient as a readiness signal. Synthetic file I/O must pass and an asynchronous loopback socket control must fail classification. Missing companion evidence never converts an unknown asynchronous call into a pass.

The observer needs bpftrace 0.24 or newer. The Ubuntu 24.04 package (0.20) refuses to start it, so CI downloads a pinned release, verifies its SHA-256, and passes it to the collector as `SONGSEAL_BPFTRACE`. If the observer cannot start, the collector prints its error and stops before running the application.

Implementation references: [Linux trace events](https://github.com/torvalds/linux/blob/master/include/trace/events/io_uring.h), [operation dispatch](https://github.com/torvalds/linux/blob/master/io_uring/opdef.c), and [bpftrace lifecycle/systemd behavior](https://bpftrace.org/docs/release_024/language). The collector must be requalified when its kernel/tool dependencies change.

Build metadata records the checkout observed when the report is written. A local report alone does not prove that an existing artifact was rebuilt from that checkout. Use a clean exact-revision CI build and its logs, hashes and provenance for release evidence.