#!/usr/bin/env bash
set -euo pipefail
adb install "$RUNNER_TEMP/direct.apk"
adb install "$APK_PATH"
adb shell pm path ru.poputi.app | grep '^package:'
adb shell pm path "$ANDROID_APPLICATION_ID" | grep '^package:'
adb shell dumpsys package "$ANDROID_APPLICATION_ID" | grep "versionCode=$ANDROID_VERSION_CODE " > "$RUNNER_TEMP/installed-version.txt"
adb shell am start -W -n "$ANDROID_APPLICATION_ID/ru.poputi.app.MainActivity" | tee "$RUNNER_TEMP/app-start.txt"
grep -q 'Status: ok' "$RUNNER_TEMP/app-start.txt"
for attempt in $(seq 1 12); do
    if adb shell uiautomator dump /sdcard/poputi-start.xml >/dev/null 2>&1 &&
        adb exec-out cat /sdcard/poputi-start.xml > "$RUNNER_TEMP/poputi-start.xml" &&
        grep -Eq 'По пути|Войти|Регистрация|Куда едем' "$RUNNER_TEMP/poputi-start.xml"; then
        echo 'Android 11 AOSP: both packages installed independently and the new app UI opened.' | tee -a out/checks.txt
        exit 0
    fi
    sleep 3
done
echo 'The new app UI was not detected.' >&2
exit 1
