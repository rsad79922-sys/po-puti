#!/usr/bin/env bash
set -euo pipefail
screen="${1:?android15 or android11}"
[[ "$screen" = android15 || "$screen" = android11 ]] || exit 2
package=ru.vputipoputka.poputi
runner="$package.test/androidx.test.runner.AndroidJUnitRunner"
adb reverse tcp:19088 tcp:19088
if [[ "$screen" = android15 ]]; then
  adb install --no-streaming -r out/rustore/published.apk
  adb install --no-streaming -r -t out/signed-test.apk
  adb shell am instrument -w -r -e class ru.poputi.app.UpgradeContinuityTest#seedPreviousVersion "$runner" > out/upgrade-seed.txt
  node scripts/check-android-instrumentation.mjs out/upgrade-seed.txt upgrade-seed
  adb install --no-streaming -r out/po-puti-release.apk
  adb shell am instrument -w -r -e class ru.poputi.app.UpgradeContinuityTest#verifyUpdatedVersion -e expectedVersionCode "$ANDROID_VERSION_CODE" "$runner" > out/upgrade.txt
  node scripts/check-android-instrumentation.mjs out/upgrade.txt upgrade
else
  python3 -c 'import subprocess; assert "package:" not in subprocess.check_output(["adb","shell","pm","list","packages","com.google.android.gms"]).decode()'
  adb install --no-streaming -r out/po-puti-release.apk
  adb install --no-streaming -r -t out/signed-test.apk
fi
adb shell am instrument -w -r -e class ru.poputi.app.SignedReleaseFlowTest -e expectedPackage "$package" -e expectedVersionCode "$ANDROID_VERSION_CODE" "$runner" > "out/$screen.txt"
node scripts/check-android-instrumentation.mjs "out/$screen.txt"
