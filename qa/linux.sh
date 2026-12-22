#!/usr/bin/env bash
# usage: linux.sh <artifact dir> <repo> <qa> <out>
set -uo pipefail
dir=$1 repo=$2 qa=$3 out=$4 t=$RUNNER_TEMP; say(){ echo "$*" | tee -a "$out"; }
sudo apt-get install -y -qq "$dir/songseal_1.0.0_amd64.deb" >/dev/null 2>"$t/apt.err"; say "$(. /etc/os-release; echo "$PRETTY_NAME") deb install exit=$?"
exe=/opt/Songseal/songseal; ls -l /opt/Songseal/chrome-sandbox | tee -a "$out"
tr_(){ sudo strace -u "$(id -un)" -E HOME="$HOME" -E DISPLAY="${DISPLAY:-}" -E XAUTHORITY="${XAUTHORITY:-}" "${@:2}" ; }
rep(){ local n=$2; grep -E 'connect\(|sendto\(|sendmsg\(|sendmmsg\(' "$1" | grep -E 'sin_addr|sin6_addr|inet_pton' > "$1.in"; grep -vE '"127\.|"::1"' "$1.in" > "$1.ext"
 say "$n: trace lines=$(wc -l <"$1"), internet-address calls=$(wc -l <"$1.in"), non-loopback=$(wc -l <"$1.ext")"; sed -E 's/^[0-9]+ +//' "$1.ext" | cut -c1-150 | sort | uniq -c | head -5 | while read -r l; do say "   $l"; done; }
sudo strace -u "$(id -un)" -E ELECTRON_RUN_AS_NODE=1 -f -qq -e trace=%network -o "$t/ctl" "$exe" "$qa/net-control.cjs" 2>&1 | tail -1 | tee -a "$out"; rep "$t/ctl" 'CONTROL (must show traffic)'
Xvfb :77 -screen 0 1280x900x24 >/dev/null 2>&1 & export DISPLAY=:77; sleep 2
tr_ x -f -qq -e trace=%network -o "$t/cold" timeout 60 "$exe" --user-data-dir="$t/prof" >"$t/cold.log" 2>&1; say "cold start ended with $? (124 means it ran the full 60s)"; rep "$t/cold" 'COLD START 60s'
cat > "$t/wrap.sh" <<W
#!/bin/bash
exec sudo strace -u $(id -un) -E HOME=$HOME -E DISPLAY=:77 -f -qq -e trace=%network -o $t/fun $exe "\$@"
W
chmod +x "$t/wrap.sh"
(cd "$repo" && SONGSEAL_PACKAGED_EXECUTABLE="$t/wrap.sh" node scripts/run-packaged-smoke.mjs >"$t/smoke.log" 2>&1); say "deb functional run exit=$? $(tail -1 "$t/smoke.log" | cut -c1-250)"; sudo chmod a+r "$t/fun"; rep "$t/fun" 'FUNCTIONAL RUN'
cp "$dir/Songseal-1.0.0.AppImage" "$t/a.AppImage"; chmod +x "$t/a.AppImage"; timeout 25 "$t/a.AppImage" --user-data-dir="$t/p2" >"$t/ai.log" 2>&1; say "AppImage direct launch exit=$? (124 means it kept running) $(grep -iE 'fatal|sandbox|fuse|error while' "$t/ai.log" | head -2 | cut -c1-220 | tr '\n' ' ')"
sudo apt-get install -y -qq libfuse2t64 >/dev/null 2>&1; timeout 25 "$t/a.AppImage" --user-data-dir="$t/p3" >"$t/ai2.log" 2>&1; say "AppImage with libfuse2 installed exit=$? $(grep -iE 'fatal|sandbox|fuse|error while' "$t/ai2.log" | head -2 | cut -c1-260 | tr '\n' ' ')"
sudo apt-get remove -y -qq songseal >/dev/null 2>&1; say "after removal, program present=$([ -e $exe ] && echo yes || echo no)"
