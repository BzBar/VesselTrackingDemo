#!/bin/sh
# Preflight for `make up-enterprise` (SPEC §5.10): refuse a dev profile, the dev/localhost TLS cert or a
# runtime DB role password (VTC_APP_DB_PASSWORD) that is missing or equal to the owner's.
# Usage: enterprise-preflight.sh <env-file>. Shell env wins over the env file, as in docker compose.
set -eu
ENV_FILE=$1
COMPOSE_DIR=$(cd "${VTC_COMPOSE_DIR:-$(dirname "$0")}" && pwd -P) # override: tests

fail() { echo "up-enterprise refused: $*" >&2; exit 1; }
# Last KEY=value line of the env file, surrounding quotes stripped. Never echoed.
from_file() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }

profile=${APP_PROFILE:-$(from_file APP_PROFILE)}
case "$profile" in
  enterprise_test | production) ;;
  *) fail "APP_PROFILE must be enterprise_test or production" ;;
esac

app_pw=${VTC_APP_DB_PASSWORD:-$(from_file VTC_APP_DB_PASSWORD)}
[ -n "$app_pw" ] || fail "VTC_APP_DB_PASSWORD is not set"
[ "$app_pw" != "${POSTGRES_PASSWORD:-$(from_file POSTGRES_PASSWORD)}" ] ||
  fail "VTC_APP_DB_PASSWORD must differ from POSTGRES_PASSWORD"

cert_dir=${TLS_CERT_DIR:-$(from_file TLS_CERT_DIR)}
[ -n "$cert_dir" ] || fail "TLS_CERT_DIR is not set"
# Compose resolves relative paths against infra/compose.
case "$cert_dir" in /*) ;; *) cert_dir=$COMPOSE_DIR/$cert_dir ;; esac
resolved=$(cd "$cert_dir" 2>/dev/null && pwd -P) || fail "TLS_CERT_DIR does not exist"
[ "$resolved" != "$COMPOSE_DIR/certs" ] || fail "TLS_CERT_DIR points at the dev cert (infra/compose/certs)"
[ -f "$resolved/tls.crt" ] && [ -f "$resolved/tls.key" ] || fail "TLS_CERT_DIR needs tls.crt and tls.key"
# -text, not -ext: LibreSSL (macOS) has no -ext.
text=$(openssl x509 -in "$resolved/tls.crt" -noout -text 2>/dev/null) || fail "TLS_CERT_DIR/tls.crt is not a readable cert"
if printf '%s\n' "$text" | grep -Eqi 'Subject:.*CN ?= ?localhost|DNS:localhost|IP Address:127\.0\.0\.1'; then
  fail "TLS_CERT_DIR cert is for localhost (dev cert); use the internal CA cert"
fi
