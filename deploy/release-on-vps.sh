#!/usr/bin/env bash
# Release a CI-verified main commit; called only after the reusable verification gate.
# Only code and po-puti systemd service are changed. Nginx/firewall/DNS are untouched.
set -Eeuo pipefail
exec 9>/run/lock/po-puti-deploy.lock
flock -n 9 || { echo "Another deployment is running" >&2; exit 2; }
umask 077
export LC_ALL=C
TARGET_SHA="${1:-}"
APP=/opt/po-puti
DB=/var/lib/po-puti/po-puti.sqlite
BACKUP_ROOT=/var/backups/po-puti
UPLOADS=/var/lib/po-puti/uploads

if [[ ! "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]]; then echo 'Invalid commit SHA' >&2; exit 2; fi
if [[ "$(id -u)" -ne 0 ]]; then echo 'Requires privileged deploy account (sudo -n)' >&2; exit 2; fi
for cmd in git node npm systemctl curl mktemp install tar flock; do
  command -v "$cmd" >/dev/null || { echo "Missing command: $cmd" >&2; exit 2; }
done
test -d "$APP/.git" || { echo 'Missing git checkout' >&2; exit 2; }
test -f "$DB" || { echo 'Missing live SQLite database; refusing' >&2; exit 2; }
test "$(git -C "$APP" branch --show-current)" = main || { echo 'Checkout must be on main' >&2; exit 2; }
test -z "$(git -C "$APP" status --porcelain)" || { echo 'Local git changes detected; refusing' >&2; exit 2; }
systemctl is-active --quiet po-puti || { echo 'Application service is not active' >&2; exit 2; }
curl --noproxy '*' -fsS --connect-timeout 3 --max-time 8 http://127.0.0.1:8080/api/health |
  grep -q '"ok":true' || { echo 'Old backend is unhealthy' >&2; exit 2; }

PREVIOUS_SHA="$(git -C "$APP" rev-parse HEAD)"
echo "Installed SHA: $PREVIOUS_SHA"
echo "Candidate SHA: $TARGET_SHA"

# Download candidate and check fast-forward before touching live data or service.
git -C "$APP" fetch --no-tags origin main
git -C "$APP" merge-base --is-ancestor "$TARGET_SHA" origin/main || { echo "Candidate is not on main" >&2; exit 2; }
git -C "$APP" cat-file -e "$TARGET_SHA^{commit}"
git -C "$APP" merge-base --is-ancestor "$PREVIOUS_SHA" "$TARGET_SHA" ||
  { echo 'Cannot fast-forward existing production checkout' >&2; exit 2; }
git -C "$APP" cat-file -e "$TARGET_SHA:server/server.mjs"
git -C "$APP" cat-file -e "$TARGET_SHA:www/index.html"

# Validate candidate in an isolated directory before stopping the working service.
CANDIDATE=$(mktemp -d /tmp/po-puti-candidate.XXXXXXXX)
trap 'rm -rf "$CANDIDATE"' EXIT
git -C "$APP" archive "$TARGET_SHA" | tar -x -C "$CANDIDATE"
(
  cd "$CANDIDATE"
  # The isolated checks exercise build-time dependencies (for example plist).
  # Install the full locked dependency set only for validation; never move it live.
  if [[ -f package-lock.json ]]; then (umask 022; npm ci --include=dev --ignore-scripts); fi
  node scripts/check.mjs
  node scripts/test.mjs
  node scripts/build.mjs
  # Reinstall just the locked runtime dependencies before moving them to production.
  if [[ -f package-lock.json ]]; then (umask 022; npm ci --omit=dev --ignore-scripts); fi
)

# A migrated database cannot be rolled back to positional INSERT statements.
# Require a tested compatibility bridge BEFORE any migration reaches live data.
if [[ -f "$CANDIDATE/server/lifecycle.mjs" ]] && grep -Eq 'INSERT INTO (rides|requests|notifications|reports) VALUES' "$APP/server/server.mjs"; then
  echo 'ROLLBACK_BRIDGE_REQUIRED: install the explicit-column compatibility release before lifecycle v3' >&2
  exit 2
fi

# Refuse to publish email-only signup until required mail settings exist; do not stop the current service.
if [[ -f /etc/po-puti/po-puti.env ]]; then
  node --input-type=module <<'PREFLIGHT'
import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
const env=parseEnv(readFileSync('/etc/po-puti/po-puti.env','utf8'));
if(env.PUBLIC_ORIGIN==='https://vputipoputka.ru'){
  const missing=['SMTP_HOST','SMTP_USER','SMTP_PASSWORD'].filter(k=>!env[k]);
  if(env.EMAIL_AUTH_ENABLED!==undefined && env.EMAIL_AUTH_ENABLED!=='1')missing.push('EMAIL_AUTH_ENABLED');
  if((env.EMAIL_AUTH_SECRET||'').length<32)missing.push('EMAIL_AUTH_SECRET');
  if((env.SMTP_FROM??'rekor@inbox.ru').toLowerCase()!=='rekor@inbox.ru')missing.push('SMTP_FROM');
  if(missing.length){
    console.error('Email registration is not ready. Check '+missing.join(', '));
    process.exit(2);
  }
  for(const key of ['TELEGRAM_BOT_TOKEN','MAX_BOT_TOKEN'])if(!env[key])console.warn('Mini App login unavailable: '+key+' is missing');
}
PREFLIGHT
fi

# Consistent online SQLite backup in WAL mode. Create destination exclusively.
install -d -m 0700 "$BACKUP_ROOT"
SHORT_SHA="$(printf '%s' "$TARGET_SHA" | cut -c1-8)"
BACKUP="$BACKUP_ROOT/po-puti-$(date -u +%Y%m%dT%H%M%SZ)-$SHORT_SHA.sqlite"
UPLOAD_BACKUP="$BACKUP_ROOT/po-puti-$(date -u +%Y%m%dT%H%M%SZ)-$SHORT_SHA-uploads.tar.gz"
export POPUTI_LIVE_DB="$DB" POPUTI_BACKUP_DB="$BACKUP"
node --input-type=module <<'JS'
import {DatabaseSync,backup} from 'node:sqlite';
import {openSync,closeSync,unlinkSync,statSync} from 'node:fs';
const source=process.env.POPUTI_LIVE_DB,destination=process.env.POPUTI_BACKUP_DB;
let created=false,db;
try{
  closeSync(openSync(destination,'wx',0o600));created=true;
  db=new DatabaseSync(source,{readOnly:true});
  await backup(db,destination);db.close();db=null;
  const verify=new DatabaseSync(destination,{readOnly:true});
  try{
    if(verify.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok')
      throw new Error('SQLite integrity check failed');
    verify.prepare('SELECT count(*) as n FROM users').get();
    verify.prepare('SELECT count(*) as n FROM rides').get();
    if(!statSync(destination).size)throw new Error('Empty backup');
  }finally{verify.close();}
  console.log('Verified SQLite backup created outside /opt/po-puti');
}catch(e){
  if(db)db.close();
  if(created){try{unlinkSync(destination)}catch{}}
  console.error('Backup failed:',e.message);process.exitCode=1;
}
JS

# Keep an erasure ledger alongside the snapshot; recovery must additionally use
# the newest ledger retained in DATA_DIR, never roll it back with the code.
if [[ -f /var/lib/po-puti/privacy-erasure.jsonl ]]; then
 cp -p /var/lib/po-puti/privacy-erasure.jsonl "$BACKUP_ROOT/po-puti-$SHORT_SHA-privacy-erasure-$(date -u +%Y%m%dT%H%M%SZ).jsonl"
fi
# Images may now be removed only by explicit account erasure. A missing image in
# an old DB snapshot must be reconciled using the latest ledger during recovery.
if [[ -d "$UPLOADS" ]]; then
  tar -C /var/lib/po-puti -czf "$UPLOAD_BACKUP" uploads
else
  tar -czf "$UPLOAD_BACKUP" --files-from /dev/null
fi
tar -tzf "$UPLOAD_BACKUP" >/dev/null

# Preserve a stable HMAC key for bonus identity. No campaign is activated.
# The private file itself is never published or printed. Refuse rotation.
if [[ -f "$CANDIDATE/deploy/prepare-bonus-key.mjs" ]]; then
  node "$CANDIDATE/deploy/prepare-bonus-key.mjs" /etc/po-puti/po-puti.env "$DB" "$BACKUP_ROOT/po-puti-$SHORT_SHA-bonus-env-$(date -u +%Y%m%dT%H%M%SZ).backup"
fi

# Rollback previous source on failing service start or health check.
DEPLOY_STARTED=0
DEPS_CHANGED=0
rollback(){
  local original_status=$?
  trap - ERR
  if [[ "$DEPLOY_STARTED" -eq 1 ]]; then
    echo "Release failed, restoring $PREVIOUS_SHA"
    systemctl stop po-puti || true
    # Keep live data and uploaded files. Replacing only the main SQLite file
    # while WAL/SHM exist can corrupt it and erase successful user writes.
    # A data restore is a separate, offline operator procedure.
    (umask 022; git -C "$APP" reset --hard "$PREVIOUS_SHA") || true
    printf "RELEASE_SHA=%s\n" "$PREVIOUS_SHA" > /var/lib/po-puti-release.env
    if [[ "$DEPS_CHANGED" -eq 1 ]]; then
      # Dependencies are disposable build output; never touch DATA_DIR or uploads.
      rm -rf "$APP/node_modules"
      if [[ -d "$CANDIDATE/previous-node_modules" ]]; then mv "$CANDIDATE/previous-node_modules" "$APP/node_modules"; fi
    fi
    systemctl start po-puti || true
    systemctl is-active --quiet po-puti || echo 'WARNING: service needs manual attention' >&2
  fi
  exit "$original_status"
}
trap rollback ERR
DEPLOY_STARTED=1
systemctl stop po-puti
# Runtime source is public. Keep fresh tracked files readable by poputi while
# preserving the private umask for backups, env and data outside this subshell.
(umask 022; git -C "$APP" merge --ff-only "$TARGET_SHA")
if [[ -d "$CANDIDATE/node_modules" ]]; then
  if [[ -d "$APP/node_modules" ]]; then mv "$APP/node_modules" "$CANDIDATE/previous-node_modules"; fi
  DEPS_CHANGED=1
  mv "$CANDIDATE/node_modules" "$APP/node_modules"
fi
node --check "$APP/server/server.mjs"
printf "RELEASE_SHA=%s\n" "$TARGET_SHA" > /var/lib/po-puti-release.env
systemctl start po-puti

healthy=0
for ((attempt=1; attempt<=10; attempt++)); do
  if curl --noproxy '*' -fsS --connect-timeout 2 --max-time 4 \
    http://127.0.0.1:8080/api/health | node --input-type=module -e 'let s="";for await(const c of process.stdin)s+=c;const h=JSON.parse(s);if(!h.ok||h.release!==process.argv[1])process.exit(1)' "$TARGET_SHA"; then
    healthy=1; break
  fi
  sleep 2
done
test "$healthy" -eq 1 || { echo 'New backend health failed' >&2; false; }
curl --noproxy '*' -fsS --connect-timeout 5 --max-time 12 \
  https://vputipoputka.ru/api/health | grep -q '"ok":true' ||
  { echo 'HTTPS health failed from VPS; rolling back' >&2; false; }
test "$(git -C "$APP" rev-parse HEAD)" = "$TARGET_SHA"
trap - ERR
DEPLOY_STARTED=0
echo "RELEASE_OK: $TARGET_SHA. Verified backup: $BACKUP"
echo 'Note: operator/device reliability still requires independent observation.'
