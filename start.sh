#!/usr/bin/env bash
set -euo pipefail
umask 077
receiver_key=/run/racion-install.pem
[[ -s $receiver_key ]] || { printf '%s\n' 'На VPS требуется временный ключ установки.' >&2; exit 1; }
actual_key=$(openssl pkey -in "$receiver_key" -pubout -outform DER | sha256sum | cut -d ' ' -f1)
[[ $actual_key = 'd30cf30eec331ecc39b8427db32916a3576fe7d249743b6902780873fb176efd' ]] || { printf '%s\n' 'Нужен открытый ключ, соответствующий ключу установки на этом VPS.' >&2; exit 1; }
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
temp_dir=$(mktemp -d)
trap 'rm -rf -- "$temp_dir"' EXIT
cd -- "$temp_dir"
cp -- "$source_dir/archive.enc" archive.enc
printf '%s  archive.enc\n' 'b9120d761f19c87721335859f732ee4ef4c7d440077e239e121d59db1f8124f6' | sha256sum --check --status
printf '%s\n' 'MCowBQYDK2VuAyEAW5SocjI/Ehnb95UNvnvgHFUthcLzymURKN/mgofrbEM=' | base64 -d > sender.der
openssl pkeyutl -derive -inkey "$receiver_key" -peerform DER -peerkey sender.der -out shared
sha256sum shared | cut -d ' ' -f1 > password
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in archive.enc -pass file:password | tar --no-same-owner -xz
bash ./install.sh
rm -f -- "$receiver_key"
