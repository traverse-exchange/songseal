#!/usr/bin/env bash
set -euo pipefail
: "${SONGSEAL_TRACE_DIR:?Set an evidence directory}"
test "$#" -gt 0
mkdir -p "$SONGSEAL_TRACE_DIR"
# Root tracer + original-user tracee preserves the Chromium setuid sandbox.
# Never pass --no-sandbox. -s 0 avoids recording message or password contents.
exec sudo --preserve-env=DISPLAY,XAUTHORITY,HOME,DBUS_SESSION_BUS_ADDRESS \
  strace -u "$(id -un)" -ff -ttt -yy -s 0 -o "$SONGSEAL_TRACE_DIR/trace" \
  -e trace=%network,%process,write,writev,pwrite64,pwritev,pwritev2,sendfile,splice,vmsplice,tee,dup,dup2,dup3,close,close_range,fcntl,io_uring_setup,io_uring_enter,io_uring_register \
  "$@"
