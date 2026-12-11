#!/usr/bin/env bash
# Minimal static file server for cloud-init seeds, run by socat once per
# connection (stdin/stdout = the TCP stream). GET/HEAD only; paths must look
# like /<node>/<file> with no dots, so nothing outside SEED_ROOT can be read.
set -uo pipefail
root="${SEED_ROOT:?}"
logf="${SEED_LOG:-/dev/null}"

read -r method path _ || exit 0
method=${method%$'\r'}; path=${path%$'\r'}; path=${path%%\?*}
while IFS= read -r line; do [[ -z "${line%$'\r'}" ]] && break; done   # drain headers

note() { printf '[seed-http] %s %s %s %s\n' "${SOCAT_PEERADDR:-?}" "$method" "$path" "$1" | tee -a "$logf" >&2; }
reply() { printf 'HTTP/1.0 %s\r\nContent-Type: text/plain\r\nContent-Length: %s\r\nConnection: close\r\n\r\n' "$1" "$2"; }

if [[ "$method" != GET && "$method" != HEAD ]]; then
  reply "405 Method Not Allowed" 0; note 405; exit 0
fi
file="$root$path"
if [[ "$path" =~ ^/[a-z0-9-]+/[a-z-]+$ && -f "$file" ]]; then
  reply "200 OK" "$(stat -c %s "$file")"
  [[ "$method" == GET ]] && cat "$file"
  note 200
else
  reply "404 Not Found" 0; note 404
fi
