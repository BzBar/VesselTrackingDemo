#!/bin/sh
# Renders ALLOWED_CIDRS / ALLOWED_HOSTS (comma or space separated) into nginx config.
# Runs from the nginx image's /docker-entrypoint.d before nginx starts; bad input stops the container.
set -eu
set -f # no globbing of env values
out="${VTC_PROXY_CONF_DIR:-/etc/nginx/conf.d}"
IFS=', '

allow=""
for cidr in ${ALLOWED_CIDRS:-}; do
  case "$cidr" in
    '') continue ;;
    *[!0-9A-Fa-f:./]*) echo "ALLOWED_CIDRS: invalid entry '$cidr'" >&2; exit 1 ;;
  esac
  allow="${allow}allow $cidr;
"
done
[ -n "$allow" ] || { echo "ALLOWED_CIDRS is empty; refusing to start" >&2; exit 1; }

names=""
for host in ${ALLOWED_HOSTS:-localhost}; do
  case "$host" in
    '') continue ;;
    *[!0-9A-Za-z.*_-]*) echo "ALLOWED_HOSTS: invalid entry '$host'" >&2; exit 1 ;;
  esac
  names="$names $host"
done
[ -n "$names" ] || { echo "ALLOWED_HOSTS is empty; refusing to start" >&2; exit 1; }

# http-level allow/deny: every server inherits it; nginx answers 403 to anything else.
printf '%sdeny all;\n' "$allow" > "$out/vtc-allow.conf"
printf 'server_name%s;\n' "$names" > "$out/vtc-hosts.inc"
