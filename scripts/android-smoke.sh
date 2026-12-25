#!/bin/sh
# Launches the installed app on the connected Android device and checks its screens.
set -eu
adb shell am start -W -n app.songseal.mobile/.MainActivity
sleep 8
adb shell pidof app.songseal.mobile
adb exec-out screencap -p > android-runtime/launch.png
# Android sometimes kills its own dump tool as it exits (status 137). A dump that never works still fails.
for attempt in 1 2 3; do
  adb shell rm -f /sdcard/songseal-window.xml
  if adb shell uiautomator dump /sdcard/songseal-window.xml; then break; fi
  [ "$attempt" -lt 3 ]
done
adb pull /sdcard/songseal-window.xml android-runtime/window.xml
python3 scripts/android-functional-accessibility.py
