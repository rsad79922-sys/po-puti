#!/usr/bin/env bash
# Public APKs and release metadata only. Account/trip database is never accessed.
set -euo pipefail
set +x
umask 077
mode="${1:?load, save or sign}"
[[ "$mode" = load || "$mode" = save || "$mode" = sign ]] || exit 2
test "${DEPLOY_USER:-}" = root
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || exit 2
ssh_dir="$RUNNER_TEMP/rustore-ssh-$mode"
trap 'rm -rf "$ssh_dir"' EXIT
bash deploy/prepare-ssh.sh "$ssh_dir"
port="$(cat "$ssh_dir/port")"
options=(-i "$ssh_dir/key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$ssh_dir/known_hosts" -o ConnectTimeout=12)
host="$DEPLOY_USER@$DEPLOY_HOST"
stage="/var/lib/po-puti-rustore-builds/run-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
mkdir -p out/rustore
if [[ "$mode" = load ]]; then
  # A missing baseline is an explicit release blocker, not permission to change identity.
  ssh "${options[@]}" -p "$port" "$host" 'if test -f /var/lib/po-puti-rustore/state.json; then cat /var/lib/po-puti-rustore/state.json; else printf null; fi' > out/rustore/state.json
  if ssh "${options[@]}" -p "$port" "$host" 'test -f /etc/po-puti/rustore-signing/published.apk'; then
    scp "${options[@]}" -P "$port" "$host:/etc/po-puti/rustore-signing/published.apk" out/rustore/published.apk
  else
    echo 'RUSTORE_BASELINE_APK_MISSING: place the current published APK in the protected signing vault; no key was generated.'
  fi
elif [[ "$mode" = sign ]]; then
  test -s out/rustore/published.apk
  fingerprint="$(node --input-type=module -e 'import {inspectApk} from "./scripts/inspect-android-apk.mjs";const m=await inspectApk("out/rustore/published.apk");if(m.package!=="ru.vputipoputka.poputi"||!m.singleSigner||m.debuggable)process.exit(1);console.log(m.certificateSHA256)')"
  [[ "$fingerprint" =~ ^[a-f0-9]{64}$ ]] || exit 2
  ssh "${options[@]}" -p "$port" "$host" "umask 077; install -d -m 0700 /var/lib/po-puti-rustore-builds '$stage'"
  scp "${options[@]}" -P "$port" scripts/rustore-sign.mjs out/release-aligned.apk out/test-aligned.apk "$ANDROID_HOME/build-tools/35.0.0/lib/apksigner.jar" "$host:$stage/"
  ssh "${options[@]}" -p "$port" "$host" "chmod 0600 '$stage/'*; node '$stage/rustore-sign.mjs' '$stage' '$fingerprint'"
  for file in po-puti-release.apk signed-test.apk certificate.pem; do scp "${options[@]}" -P "$port" "$host:$stage/$file" "out/$file"; done
else
  test -s out/rustore/state.json
  if node -e 'const s=JSON.parse(require("fs").readFileSync("out/rustore/state.json","utf8"));process.exit(s===null?0:1)'; then exit 0; fi
  # Atomic metadata checkpoint. The helper also advances the public baseline only
  # after the API reports this exact tested release ACTIVE.
  ssh "${options[@]}" -p "$port" "$host" 'umask 077; install -d -m 0700 /var/lib/po-puti-rustore'
  scp "${options[@]}" -P "$port" out/rustore/state.json "$host:/var/lib/po-puti-rustore/state-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT.next"
  ssh "${options[@]}" -p "$port" "$host" "node --input-type=module - '$GITHUB_RUN_ID' '$GITHUB_RUN_ATTEMPT'" <<'JS'
  import {readFile,rename,copyFile,mkdir,chmod,lstat} from 'node:fs/promises';
  import {createHash} from 'node:crypto';
  const [run,attempt]=process.argv.slice(2);
  if(!/^\d+$/.test(run)||!/^\d+$/.test(attempt))throw Error('Invalid checkpoint identity');
  const next='/var/lib/po-puti-rustore/state-'+run+'-'+attempt+'.next';
  const s=JSON.parse(await readFile(next,'utf8'));
  if(s===null){await rename(next,'/var/lib/po-puti-rustore/state.json');process.exit(0)}
  if(s.schema!==1||s.package!=='ru.vputipoputka.poputi'||!/^\d+$/.test(String(s.versionId))||!/^\d+$/.test(String(s.runId))||!/^\d+$/.test(String(s.attempt))||!/^[a-f0-9]{64}$/.test(s.apkSHA256||''))throw Error('Invalid checkpoint; previous state retained');
  if(s.status==='ACTIVE'&&s.tested){
    const apk='/var/lib/po-puti-rustore-builds/run-'+s.runId+'-'+s.attempt+'/po-puti-release.apk';
    const st=await lstat(apk);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0)throw Error('Unsafe baseline APK');
    if(createHash('sha256').update(await readFile(apk)).digest('hex')!==s.apkSHA256)throw Error('Published APK checkpoint differs from tested bytes');
    await mkdir('/etc/po-puti/rustore-signing',{recursive:true,mode:0o700});
    await copyFile(apk,'/etc/po-puti/rustore-signing/published.apk.next');
    await chmod('/etc/po-puti/rustore-signing/published.apk.next',0o600);
    await rename('/etc/po-puti/rustore-signing/published.apk.next','/etc/po-puti/rustore-signing/published.apk');
  }
  await chmod(next,0o600);await rename(next,'/var/lib/po-puti-rustore/state.json');
JS
fi
