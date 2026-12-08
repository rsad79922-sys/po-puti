#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

test "${DEPLOY_USER:-}" = root
ssh_dir="$RUNNER_TEMP/rustore-apk-ssh"
stage=''
port="${DEPLOY_PORT:-22}"
bash deploy/prepare-ssh.sh "$ssh_dir"
host="$DEPLOY_USER@$DEPLOY_HOST"
options=(-i "$ssh_dir/key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$ssh_dir/known_hosts" -o ConnectTimeout=12)
cleanup() {
    if [[ "$stage" =~ ^/tmp/po-puti-rustore-apk[.][A-Za-z0-9]{10}$ ]]; then
        ssh "${options[@]}" -p "$port" "$host" "rm -rf -- '$stage'" >/dev/null 2>&1 || true
    fi
    rm -rf -- "$ssh_dir"
}
trap cleanup EXIT

stage=$(ssh "${options[@]}" -p "$port" "$host" 'umask 077; mktemp -d /tmp/po-puti-rustore-apk.XXXXXXXXXX')
[[ "$stage" =~ ^/tmp/po-puti-rustore-apk[.][A-Za-z0-9]{10}$ ]]
scp "${options[@]}" -P "$port" \
    "$RUNNER_TEMP/unsigned.apk" "$ANDROID_HOME/build-tools/35.0.0/lib/apksigner.jar" "$host:$stage/"

ssh "${options[@]}" -p "$port" "$host" bash -s -- "$stage" <<'VPS'
set -euo pipefail
set +x
umask 077
stage="$1"
[[ "$stage" =~ ^/tmp/po-puti-rustore-apk[.][A-Za-z0-9]{10}$ ]]
test "$(stat -c '%u:%a' "$stage")" = 0:700
vault=/etc/po-puti/android-signing
key="$vault/po-puti-release.p12"
pass="$vault/store-password"
alias=po-puti-direct-release
expected=ed3b275f3ed7c69b578f14be2c701260d6fcb5a8238822e27de88788dc91cf12
test ! -L "$vault" && test "$(stat -c '%u:%a' "$vault")" = 0:700
for file in "$key" "$pass"; do
    test -f "$file" && test ! -L "$file"
    test "$(stat -c '%u:%a' "$file")" = 0:600
done
signer=$(keytool -exportcert -storetype PKCS12 -keystore "$key" -storepass:file "$pass" -alias "$alias" | sha256sum | cut -d' ' -f1)
test "$signer" = "$expected"
java -jar "$stage/apksigner.jar" sign --ks "$key" --ks-type PKCS12 --ks-key-alias "$alias" \
    --ks-pass "file:$pass" --v4-signing-enabled false --out "$stage/signed.apk" "$stage/unsigned.apk"
java -jar "$stage/apksigner.jar" verify --print-certs "$stage/signed.apk" > "$stage/verification.txt"
grep -Fxq "Signer #1 certificate SHA-256 digest: $expected" "$stage/verification.txt"
VPS

mkdir -p out
scp "${options[@]}" -P "$port" "$host:$stage/signed.apk" out/po-puti-1.3.0-11-rustore.apk
