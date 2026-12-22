#!/usr/bin/env bash
# usage: mac.sh <artifact dir> <dmg> <repo> <qa> <out>
set -uo pipefail
dir=$1 dmg=$2 repo=$3 qa=$4 out=$5; say(){ echo "$*" | tee -a "$out"; }
say "$(uname -m) macOS $(sw_vers -productVersion) $dmg sha256=$(shasum -a 256 "$dir/$dmg" | cut -c1-64) bytes=$(stat -f %z "$dir/$dmg")"
mnt=$(mktemp -d); hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$dir/$dmg" >/dev/null && ditto "$mnt/Songseal.app" /Applications/Songseal.app; hdiutil detach "$mnt" >/dev/null
app=/Applications/Songseal.app exe=/Applications/Songseal.app/Contents/MacOS/Songseal
say "binary $(lipo -archs "$exe")"
say "codesign: $(codesign --verify --deep --strict "$app" 2>&1 | head -2 | tr '\n' ' ') / $(codesign -dv "$app" 2>&1 | grep -E 'Signature|TeamId' | tr '\n' ' ')"
say "gatekeeper: $(spctl --assess --type execute -v "$app" 2>&1 | tr '\n' ' ')"
cap(){ sudo tcpdump -i pktap,all -k NP -n -l > "$1" 2>"$1.err" & sleep 4; }
stopcap(){ sleep 3; sudo pkill -INT tcpdump; sleep 2; }
rep(){ local f=$1 n=$2; local all ss ext; all=$(wc -l < "$f"); ss=$(grep -c 'proc Songseal' "$f"); grep 'proc Songseal' "$f" | grep -vE '(IP 127[.]|IP6 ::1[.])' > "$f.ext"; ext=$(wc -l < "$f.ext")
 say "$n: packets from all programs=$((all)), Songseal=$ss, Songseal non-loopback=$((ext))"; sed -E 's/^[0-9:.]+ //' "$f.ext" | cut -c1-170 | head -5 | while read -r l; do say "   $l"; done; }
t=$RUNNER_TEMP
for m in control page; do cap "$t/$m"; node "$qa/ways-out.mjs" $m "$exe" "$repo" 2>&1 | tail -1 | tee -a "$out"; stopcap; rep "$t/$m" "WAYS OUT $m (control must show traffic)"
 say "   names in any DNS packet: $(grep -oE 'ss-[a-z-]+-secret' "$t/$m" | sort | uniq -c | tr '\n' ' ')"; done
cap "$t/cold"; "$exe" --user-data-dir="$t/prof" >"$t/app.log" 2>&1 & pid=$!; sleep 64; if kill -0 $pid 2>/dev/null; then say "cold start: still running after 60s"; else say "cold start: exited early: $(tail -3 "$t/app.log" | tr '\n' ' ')"; fi; kill $pid 2>/dev/null; stopcap; rep "$t/cold" 'COLD START 60s'
cap "$t/fun"; (cd "$repo" && SONGSEAL_PACKAGED_EXECUTABLE="$exe" node scripts/run-packaged-smoke.mjs >"$t/smoke.log" 2>&1); say "functional run exit=$? $(tail -1 "$t/smoke.log")"; stopcap; rep "$t/fun" 'FUNCTIONAL RUN'
