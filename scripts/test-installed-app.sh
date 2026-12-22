#!/usr/bin/env bash
# Installs a finished desktop installer on this machine, runs the packaged app
# test from the installed location, then uninstalls it. Use a disposable machine.
set -euo pipefail
installers=$(cd "${1:?Usage: test-installed-app.sh INSTALLER_DIRECTORY}" && pwd)
cd "$(dirname "$0")/.."

only() {
  if [ "$#" -ne 1 ] || [ ! -e "$1" ]; then echo "Expected one match, found: $*" >&2; exit 1; fi
  printf '%s\n' "$1"
}

smoke() {
  echo "Running $1"
  SONGSEAL_PACKAGED_EXECUTABLE="$1" "${@:2}" node scripts/run-packaged-smoke.mjs
}

case "$(uname -s)" in
  Linux)
    package=$(only "$installers"/*.deb)
    sudo apt-get update
    sudo apt-get install -y xvfb "$package"
    # No sandbox changes here: the package itself must leave the app able to start.
    smoke /opt/Songseal/songseal xvfb-run -a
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
    rm -rf /Applications/Songseal.app
    ;;
  MINGW* | MSYS*)
    setup=$(only "$installers"/*Setup*.exe)
    MSYS2_ARG_CONV_EXCL='*' "$setup" /S
    programs=$(cygpath "$LOCALAPPDATA")/Programs
    app=$(find "$programs" -name Songseal.exe)
    app=$(only "$app")
    smoke "$(cygpath -w "$app")"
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
