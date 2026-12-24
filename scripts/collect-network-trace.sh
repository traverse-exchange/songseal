#!/usr/bin/env bash
set -euo pipefail
: "$NETWORK_TRACE_DIR"
test "$#" -gt 0
mkdir -p "$NETWORK_TRACE_DIR"
evidence=$(readlink -f "$NETWORK_TRACE_DIR")
executable=$(readlink -f "$(command -v -- "$1")")
shift
test -x "$executable"
script_dir=$(cd "$(dirname "$0")" && pwd)
unit="network-trace-uring-$$"
# The Ubuntu 24.04 package (0.20) cannot run this observer. Name the reviewed
# binary explicitly so an older system copy is never picked up silently.
bpftrace=$(readlink -f "$(command -v -- "${NETWORK_TRACE_BPFTRACE:-bpftrace}")")
test -x "$bpftrace"
cleanup() {
  status=$?
  trap - EXIT INT TERM
  sudo systemctl stop "$unit" || status=1
  sudo systemctl show "$unit" --property=Result,ExecMainStatus > "$evidence/uring-service.txt" || status=1
  if ! grep -q '"event":"observer-complete"' "$evidence/uring.jsonl"; then status=1; fi
  exit "$status"
}
# Type=notify waits until all BPF probes are attached. BEGIN alone is too early.
# KillMode=mixed interrupts only bpftrace, so the helper that serves its bundled
# files stays alive until the final events are written.
if ! sudo systemd-run --quiet --unit="$unit" --service-type=notify \
  --property=TimeoutStartSec=20 --property=TimeoutStopSec=10 --property=KillSignal=SIGINT --property=KillMode=mixed \
  --property="StandardOutput=append:$evidence/uring.jsonl" \
  --property="StandardError=append:$evidence/uring.stderr" \
  --setenv=BPFTRACE_PERF_RB_PAGES=256 \
  "$bpftrace" -q -k "$script_dir/observe-uring.bt" "$executable"; then
  echo "Kernel observer failed to start:" >&2
  cat "$evidence/uring.stderr" >&2 || true
  exit 1
fi
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
python3 -c 'import json,sys; print(json.dumps(dict(ready=True,method="systemd-notify",executable=sys.argv[1])))' "$executable" > "$evidence/uring-ready.json"
# Root tracer + original-user tracee preserves the Chromium setuid sandbox.
# -s 0 suppresses message and password contents. No sandbox bypass flags.
sudo --preserve-env=DISPLAY,XAUTHORITY,HOME,DBUS_SESSION_BUS_ADDRESS \
  strace -u "$(id -un)" -ff -ttt -yy -s 0 -o "$evidence/trace" \
  -e trace=%network,%process,write,writev,pwrite64,pwritev,pwritev2,sendfile,splice,vmsplice,tee,dup,dup2,dup3,close,close_range,fcntl,io_uring_setup,io_uring_enter,io_uring_register \
  "$executable" "$@"
