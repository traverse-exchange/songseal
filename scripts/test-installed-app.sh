#!/usr/bin/env bash
# Installs a finished desktop installer on this machine, runs the app tests from
# the installed location, then uninstalls it. Use a disposable machine.
# Usage: test-installed-app.sh INSTALLERS [--upgrade-from OLDER_INSTALLERS] [--exchange DIRECTORY]
#        test-installed-app.sh INSTALLERS --exchange-only DIRECTORY
# On Windows and Linux it can also upgrade from an older installer, and swap songs with other
# machines through a directory. See installed-app-checks.mjs.
set -euo pipefail
installers=$(cd "${1:?Usage: test-installed-app.sh INSTALLER_DIRECTORY}" && pwd)
shift
older='' exchange='' exchange_only=''
while [ "$#" -gt 0 ]; do
  mkdir -p "$2"
  directory=$(cd "$2" && pwd)
  case "$1" in
    --upgrade-from) older=$directory ;;
    --exchange) exchange=$directory ;;
    --exchange-only) exchange_only=$directory ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
  shift 2
done
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
native() { if command -v cygpath > /dev/null; then cygpath -w "$1"; else printf '%s\n' "$1"; fi; }

only() {
  if [ "$#" -ne 1 ] || [ ! -e "$1" ]; then echo "Expected one match, found: $*" >&2; exit 1; fi
  printf '%s\n' "$1"
}

smoke() {
  echo "Running $1"
  SONGSEAL_PACKAGED_EXECUTABLE="$1" ${runner[@]+"${runner[@]}"} node scripts/run-packaged-smoke.mjs
}

runner=()
if [ "$(uname -s)" = Linux ]; then runner=(xvfb-run -a -s '-screen 0 1400x1000x24'); fi

checks() {
  local app=$1
  shift
  echo "Running $app $*"
  SONGSEAL_PACKAGED_EXECUTABLE="$app" ${runner[@]+"${runner[@]}"} node scripts/installed-app-checks.mjs "$@"
}

everything() {
  local app=$1
  shift
  smoke "$app"
  rm -f "$full/song.wav" "$full/filler"
  echo "song" > "$full/song.wav"
  # Leave room for less than one song.
  head -c "$(($(df -Pk "$full" | awk 'END { print $4 }') * 1024 - 65536))" /dev/zero > "$full/filler"
  checks "$app" --full-disk "$(native "$full")" "$@"
}

case "$(uname -s)" in
  Linux)
    package=$(only "$installers"/*.deb)
    sudo apt-get update
    sudo apt-get install -y xvfb xdotool
    app=/opt/Songseal/songseal
    # No sandbox changes here: the package itself must leave the app able to start.
    if [ -n "$exchange_only" ]; then
      sudo apt-get install -y "$package"
      checks "$app" --exchange-only "$(native "$exchange_only")"
      exit
    fi
    if [ -n "$older" ]; then
      sudo apt-get install -y "$(only "$older"/*.deb)"
      checks "$app" --before-upgrade "$(native "$scratch/upgrade")"
      sudo apt-get install -y --reinstall --allow-downgrades "$package"
      checks "$app" --after-upgrade "$(native "$scratch/upgrade")"
    else
      sudo apt-get install -y "$package"
    fi
    full=$(mktemp -d)
    sudo mount -t tmpfs -o "size=1m,uid=$(id -u)" tmpfs "$full"
    everything "$app" ${exchange:+--exchange "$exchange"}
    sudo umount "$full"
    sudo apt-get remove -y songseal
    test ! -e /opt/Songseal/songseal
    test ! -e /usr/bin/songseal
    ;;
  Darwin)
    if [ "$(uname -m)" = arm64 ]; then
      image=$(only "$installers"/*-arm64.dmg)
    else
      image=$(find "$installers" -name '*.dmg' ! -name '*-arm64.dmg')
      image=$(only "$image")
    fi
    mount=$(mktemp -d)
    hdiutil attach "$image" -nobrowse -readonly -mountpoint "$mount"
    test ! -e /Applications/Songseal.app
    ditto "$mount/Songseal.app" /Applications/Songseal.app
    hdiutil detach "$mount"
    test "$(lipo -archs /Applications/Songseal.app/Contents/MacOS/Songseal)" = "$(uname -m)"
    smoke /Applications/Songseal.app/Contents/MacOS/Songseal
    checks /Applications/Songseal.app/Contents/MacOS/Songseal
    rm -rf /Applications/Songseal.app
    ;;
  MINGW* | MSYS*)
    setup=$(only "$installers"/*Setup*.exe)
    programs=$(cygpath "$LOCALAPPDATA")/Programs
    install() {
      MSYS2_ARG_CONV_EXCL='*' "$1" /S
      app=$(find "$programs" -name Songseal.exe)
      app=$(only "$app")
      windows_app=$(cygpath -w "$app")
    }
    if [ -n "$exchange_only" ]; then
      install "$setup"
      checks "$windows_app" --exchange-only "$(native "$exchange_only")"
      exit
    fi
    if [ -n "$older" ]; then
      install "$(only "$older"/*Setup*.exe)"
      checks "$windows_app" --before-upgrade "$(native "$scratch/upgrade")"
      before=$(sha256sum "$(dirname "$app")/resources/app.asar")
      install "$setup"
      # The versions have the same number, so make sure the files really changed.
      test "$before" != "$(sha256sum "$(dirname "$app")/resources/app.asar")"
      checks "$windows_app" --after-upgrade "$(native "$scratch/upgrade")"
    else
      install "$setup"
    fi
    disk=$(cygpath -w "$scratch/full.vhd")
    printf 'create vdisk file="%s" maximum=16 type=fixed\nselect vdisk file="%s"\nattach vdisk\ncreate partition primary\nformat fs=ntfs quick\nassign letter=Q\n' "$disk" "$disk" > "$scratch/disk.txt"
    MSYS2_ARG_CONV_EXCL='*' diskpart /s "$(cygpath -w "$scratch/disk.txt")"
    full=/q
    everything "$windows_app" ${exchange:+--exchange "$(cygpath -w "$exchange")"}
    portable=$(find "$installers" -name 'Songseal *.exe' ! -name '*Setup*')
    portable=$(only "$portable")
    # The portable file unpacks itself, starts the app and tidies up after it closes. Test that,
    # then run the same tests on a copy of what it unpacked.
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-portable-app.ps1 \
      -Portable "$(cygpath -w "$portable")" -CopyTo "$(cygpath -w "$scratch/portable")"
    everything "$(cygpath -w "$scratch/portable/Songseal.exe")"
    MSYS2_ARG_CONV_EXCL='*' "$(dirname "$app")/Uninstall Songseal.exe" /S
    # The uninstaller hands over to a copy of itself and returns early.
    for _ in $(seq 60); do
      if [ ! -e "$app" ]; then break; fi
      sleep 1
    done
    test ! -e "$app"
    ;;
  *)
    echo "Unsupported system: $(uname -s)" >&2
    exit 1
    ;;
esac
echo "Installed, ran and uninstalled"
