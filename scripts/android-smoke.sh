#!/bin/sh
# Launches the installed app on the connected Android device and checks its screens.
set -eu
adb shell am start -W -n app.songseal.mobile/.MainActivity
sleep 8
adb shell pidof app.songseal.mobile
adb exec-out screencap -p > android-runtime/launch.png
adb shell uiautomator dump /sdcard/songseal-window.xml
adb pull /sdcard/songseal-window.xml android-runtime/window.xml
python3 scripts/android-functional-accessibility.py
