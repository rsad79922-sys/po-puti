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
    "$RUNNER_TEMP/unsigned.apk" "$ANDROID_HOME/build-tools/35.0.0/lib/apksigner.jar" \
    scripts/android-signing-vault.mjs "$host:$stage/"

ssh "${options[@]}" -p "$port" "$host" bash -s -- "$stage" <<'VPS'
set -euo pipefail
set +x
umask 077
stage="$1"
[[ "$stage" =~ ^/tmp/po-puti-rustore-apk[.][A-Za-z0-9]{10}$ ]]
test "$(stat -c '%u:%a' "$stage")" = 0:700
for directory in /etc/po-puti/rustore-signing /var/backups/po-puti-rustore-signing; do
    test ! -L "$directory"
    mkdir -p -m 700 -- "$directory"
    test "$(stat -c '%u:%a' "$directory")" = 0:700
done
chmod 600 "$stage/"{apksigner.jar,unsigned.apk,android-signing-vault.mjs}
cd "$stage"
flock -w 60 /etc/po-puti/rustore-signing/poputi.lock node --input-type=module <<'JS'
import { copyFile } from 'node:fs/promises';
import { prepareVault, backupVault, sign } from './android-signing-vault.mjs';

const vault = '/etc/po-puti/rustore-signing/ru.vputipoputka.poputi';
const backup = '/var/backups/po-puti-rustore-signing/ru.vputipoputka.poputi';
const key = await prepareVault(vault, { subject: 'CN=Po Puti RuStore Android Release, OU=Mobile, O=Po Puti, C=RU' });
if (key.certificateSHA256 === 'ed3b275f3ed7c69b578f14be2c701260d6fcb5a8238822e27de88788dc91cf12') {
    throw new Error('RuStore signing must use its dedicated certificate');
}
await backupVault(vault, backup);
await sign(vault, 'apksigner.jar', 'unsigned.apk', 'signed.apk', key.certificateSHA256);
await copyFile(vault + '/certificate.pem', 'certificate.pem');
JS
VPS

mkdir -p out
scp "${options[@]}" -P "$port" "$host:$stage/signed.apk" "out/po-puti-${ANDROID_APPLICATION_ID}-${ANDROID_VERSION_NAME}.apk"
scp "${options[@]}" -P "$port" "$host:$stage/certificate.pem" out/certificate.pem
