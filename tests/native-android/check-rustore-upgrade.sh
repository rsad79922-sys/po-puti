#!/usr/bin/env bash
set -euo pipefail
adb install "$RUNNER_TEMP/direct.apk"
adb install -r out/po-puti-1.3.0-11-rustore.apk
package=ru.poputi.app
adb shell dumpsys package "$package" | grep 'versionCode=11 ' > "$RUNNER_TEMP/installed-version.txt"
adb shell am start -W -n "$package/.MainActivity" | tee "$RUNNER_TEMP/app-start.txt"
grep -q 'Status: ok' "$RUNNER_TEMP/app-start.txt"
for attempt in $(seq 1 12); do
    if adb shell uiautomator dump /sdcard/poputi-start.xml >/dev/null 2>&1 &&
        adb exec-out cat /sdcard/poputi-start.xml > "$RUNNER_TEMP/poputi-start.xml" &&
        grep -Eq 'По пути|Войти|Регистрация|Куда едем' "$RUNNER_TEMP/poputi-start.xml"; then
        echo 'Android 11 AOSP: installed the public APK, upgraded in place to versionCode 11 and reached the app UI.' | tee -a out/checks.txt
        exit 0
    fi
    sleep 3
done
echo 'The upgraded app UI was not detected.' >&2
exit 1
