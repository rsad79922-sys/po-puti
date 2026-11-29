#!/usr/bin/env bash
set -euo pipefail
umask 077

domain=racion.vputipoputka.ru
old_domain=vputipoputka.ru
server_ip=130.49.129.99
templates=/opt/moy-racion/deploy
config_dir=/etc/nginx/conf.d
config_file=$config_dir/moy-racion.conf
acme_dir=/var/lib/moy-racion-acme
cert_dir=/etc/letsencrypt/live/$domain
marker='# Managed configuration for Moy Racion'
owned_digest=
challenge_file=
staging=

die() {
    printf '\n«Мой рацион» — %s\n' "$*" >&2
    exit 1
}

healthy() {
    python3 -c 'import json,sys; assert json.load(sys.stdin).get("ok") is True'
}

old_release() {
    curl --noproxy '*' -fsS --max-time 8 --resolve "$old_domain:443:127.0.0.1" \
        "https://$old_domain/api/health" | python3 -c '
import json,sys
body = json.load(sys.stdin)
assert body.get("ok") is True and body.get("backend") == "sqlite"
print(body["release"])
'
}

check_old() {
    local current
    current=$(old_release) || die 'API «По пути» не отвечает по HTTPS.'
    [[ $current == "$baseline" ]] || die 'Релиз «По пути» изменился во время настройки.'
}

new_health() {
    curl --noproxy '*' -fsS --max-time 10 --resolve "$domain:443:127.0.0.1" \
        "https://$domain/api/health" | healthy
}

digest() {
    sha256sum -- "$1" | cut -d ' ' -f 1
}

finish() {
    local status=$?
    if (( status != 0 )) && [[ -n $owned_digest && -f $config_file && ! -L $config_file ]]; then
        if [[ $(digest "$config_file") == "$owned_digest" ]]; then
            rm -- "$config_file"
            if nginx -t -q && systemctl reload nginx; then
                printf '\nКонфигурация поддомена откачена.\n' >&2
            fi
        fi
    fi
    [[ -z $challenge_file ]] || rm -f -- "$challenge_file"
    [[ -z $staging ]] || rm -rf -- "$staging"
    if (( status != 0 )); then
        printf 'Настройка HTTPS остановилась. Скопируйте последние строки вывода.\n' >&2
    fi
}

render() {
    local contents
    contents=$(<"$templates/host-$1.conf.template")
    contents=${contents//\$\{RACION_DOMAIN\}/$domain}
    contents=${contents//\$\{WEB_PORT\}/3400}
    printf '%s\n' "$contents"
}

(( EUID == 0 )) || die 'Откройте консоль с правами администратора.'
exec 9>/run/lock/moy-racion-https.lock
flock -n 9 || die 'Другой запуск настройки HTTPS ещё работает.'
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ip_list=$(getent ahostsv4 "$domain" | awk '{print $1}' | sort -u) || die "DNS ещё не указывает на $server_ip."
[[ $ip_list == "$server_ip" ]] || die "Для $domain нужна запись A с адресом $server_ip."
curl --noproxy '*' -fsS --max-time 8 http://127.0.0.1:3400/api/health | healthy || die 'Сначала нужно запустить локальный API.'
baseline=$(old_release) || die 'Нужна успешная проверка работающего «По пути».'

if [[ -e $config_file || -L $config_file ]]; then
    [[ -f $config_file && ! -L $config_file && $(head -n 1 -- "$config_file") == "$marker" ]] || die "Файл $config_file уже занят."
    new_health || die 'Найдена существующая конфигурация поддомена. Скопируйте результат проверки HTTPS.'
    check_old
    printf '\nHTTPS ГОТОВО. %s отвечает. «По пути» работает.\n' "$domain"
    exit 0
fi

command -v certbot >/dev/null || die 'На VPS требуется Certbot.'
nginx -t -q
if nginx -T 2>/dev/null | awk -v host="$domain" '
    $1 == "server_name" { for (i=2; i<=NF; i++) { sub(/;$/, "", $i); if ($i == host) found=1 } }
    END { exit !found }
'; then
    die 'Домен уже есть в конфигурации Nginx.'
fi

staging=$(mktemp -d "$config_dir/.moy-racion.XXXXXXXX")
install -d -m 0755 "$acme_dir/.well-known/acme-challenge"
printf '%s\n' "$marker" > "$staging/http"
render http >> "$staging/http"
http_digest=$(digest "$staging/http")
ln -- "$staging/http" "$config_file"
owned_digest=$http_digest
nginx -t -q
systemctl reload nginx
check_old

challenge_file=$(mktemp "$acme_dir/.well-known/acme-challenge/probe.XXXXXXXX")
printf '%s\n' racion-acme-test > "$challenge_file"
chmod 0644 "$challenge_file"
probe=$(curl --noproxy '*' -fsS --max-time 8 --resolve "$domain:80:127.0.0.1" \
    "http://$domain/.well-known/acme-challenge/${challenge_file##*/}")
[[ $probe == racion-acme-test ]] || die 'Проверка пути для выпуска сертификата не прошла.'

certbot certonly --webroot -w "$acme_dir" --cert-name "$domain" -d "$domain" \
    --non-interactive --keep-until-expiring --no-directory-hooks \
    --deploy-hook '/usr/sbin/nginx -t -q && /usr/bin/systemctl reload nginx'
[[ -r $cert_dir/fullchain.pem && -r $cert_dir/privkey.pem ]] || die 'Сертификат поддомена не найден.'

cp -- "$staging/http" "$staging/full"
render https >> "$staging/full"
[[ $(digest "$config_file") == "$owned_digest" ]] || die 'Конфигурация поддомена была изменена параллельно.'
full_digest=$(digest "$staging/full")
mv -T -- "$staging/full" "$config_file"
owned_digest=$full_digest
nginx -t -q
systemctl reload nginx
new_health || die 'Приложение не прошло HTTPS-проверку.'
check_old
printf '\nHTTPS ГОТОВО. %s отвечает. «По пути» работает на прежнем релизе.\n' "$domain"
