#!/usr/bin/env bash
# Checks deploy/caddy/nextreception.caddy against a real Caddy and the real
# API: forged identity headers never reach the API, and the API refuses
# anything that skips Caddy. Run from the repo root after `pnpm install`:
#
#   deploy/caddy/test/check.sh
#
# Needs Docker (for Caddy, on the host network) and curl. Uses local ports
# 13000 (the API), 15844 (the stand-in SSO service) and 18443 (Caddy).
set -euo pipefail

CADDY_IMAGE="caddy:2.11.4@sha256:0c994536bddb66445885237f1a5dcc1916bccea922661c76b4e9fc24061f9b52"
CONTAINER="nextreception-caddy-check"
SECRET="$(openssl rand -hex 32)"
ORIGIN="https://reception.example.org:18443"
WORK="$(mktemp -d)"
API_PID=""

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  # The API runs in its own process group (setsid): stop tsx and its child.
  if [[ -n "$API_PID" ]]; then kill -- "-$API_PID" 2>/dev/null || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# The site block as shipped, pointed at this test's ports.
sed -e 's/127\.0\.0\.1:5844/127.0.0.1:15844/' \
  -e 's/127\.0\.0\.1:3020/127.0.0.1:13000/' \
  deploy/caddy/nextreception.caddy >"$WORK/site.caddy"
cp deploy/caddy/test/stand-in-sso.caddy "$WORK/"
cat >"$WORK/Caddyfile" <<CADDY
{
	admin off
	local_certs
	skip_install_trust
	http_port 18080
	https_port 18443
}
import /work/site.caddy
import /work/stand-in-sso.caddy
CADDY

start_caddy() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker run -d --name "$CONTAINER" --network host -v "$WORK:/work:ro" \
    "$@" "$CADDY_IMAGE" caddy run --config /work/Caddyfile >/dev/null
  for _ in $(seq 1 40); do
    curl -sk -o /dev/null --resolve reception.example.org:18443:127.0.0.1 \
      "$ORIGIN/" && return
    sleep 0.25
  done
  echo "Caddy didn't start:" >&2
  docker logs "$CONTAINER" >&2
  exit 1
}

# Started as the container starts it (start.ts migrates a new database in
# the work folder first). Nothing answers at HRT_URL, so the startup sync
# fails and logs that; it doesn't matter here.
echo "Starting the API on 13000"
(
  cd apps/api
  PORT=13000 LOG_LEVEL=warn DATABASE_FILE="$WORK/nextreception.db" \
    AUTH_EMAIL_HEADER=X-User-Email AUTH_NAME_HEADER=X-User-Name \
    ADMIN_EMAILS=admin@example.org PUBLIC_ORIGIN="$ORIGIN" \
    PROXY_SECRET="$SECRET" ORGANISATION_NAME="Example Org" \
    HRT_URL=http://127.0.0.1:9 HRT_API_KEY="$(openssl rand -hex 24)" \
    EMAIL_DOMAIN=example.org \
    exec setsid node_modules/.bin/tsx --conditions=development src/start.ts
) >"$WORK/api.log" 2>&1 &
API_PID=$!
for _ in $(seq 1 40); do
  curl -s -o /dev/null http://127.0.0.1:13000/health && break
  sleep 0.25
done

echo "Starting Caddy (${CADDY_IMAGE%%@*})"
start_caddy -e NEXTRECEPTION_PROXY_SECRET="$SECRET"

failures=0
# check NAME EXPECTED ACTUAL
check() {
  if [[ "$2" == "$3" ]]; then
    echo "  ok    $1"
  else
    echo "  FAIL  $1"
    echo "        expected: $2"
    echo "        got:      $3"
    failures=$((failures + 1))
  fi
}

# Through Caddy: prints the status, then the body if there is one.
via_caddy() {
  local out
  out="$(curl -sk --resolve reception.example.org:18443:127.0.0.1 \
    -w ' %{http_code}' "$@")"
  local status="${out##* }" body="${out% *}"
  echo "$status${body:+ $body}"
}

echo "Through Caddy"
check "signed out: redirected to the SSO login" \
  "302" "$(via_caddy -o /dev/null "$ORIGIN/api/me")"
check "signed out with forged identity headers: still redirected" \
  "302" "$(via_caddy -o /dev/null -H 'X-User-Email: admin@example.org' \
    "$ORIGIN/api/me")"
check "signed in: the API sees who it is" \
  '200 {"email":"sam.example@example.org","name":"Sam Example","isAdmin":false}' \
  "$(via_caddy -b session=sam "$ORIGIN/api/me")"
check "signed in with forged email and name: the API sees the real ones" \
  '200 {"email":"sam.example@example.org","name":"Sam Example","isAdmin":false}' \
  "$(via_caddy -b session=sam -H 'X-User-Email: admin@example.org' \
    -H 'X-User-Name: Forged Name' "$ORIGIN/api/me")"
check "a forged name the SSO service doesn't send is dropped" \
  '200 {"email":"alex.example@example.org","name":null,"isAdmin":false}' \
  "$(via_caddy -b session=alex -H 'X-User-Name: Forged Name' "$ORIGIN/api/me")"
check "a forged proxy secret is replaced by Caddy's" \
  "200" "$(via_caddy -o /dev/null -b session=sam -H 'X-Proxy-Secret: forged' \
    "$ORIGIN/api/me")"
check "the health check is hidden" \
  "404" "$(via_caddy -o /dev/null "$ORIGIN/health")"
check "a change from the dashboard's own origin is let through" \
  "404" "$(via_caddy -o /dev/null -b session=sam -X POST -H "Origin: $ORIGIN" \
    "$ORIGIN/api/nothing-here")"
check "a change from another site is refused" \
  "403" "$(via_caddy -o /dev/null -b session=sam -X POST \
    -H 'Origin: https://elsewhere.example.org' "$ORIGIN/api/nothing-here")"

echo "Straight to the API, skipping Caddy"
check "refused, even with identity headers" \
  "403" "$(curl -s -o /dev/null -w '%{http_code}' \
    -H 'X-User-Email: admin@example.org' http://127.0.0.1:13000/api/me)"
check "the health check still answers, for Docker" \
  "200" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:13000/health)"

echo "Caddy without NEXTRECEPTION_PROXY_SECRET"
start_caddy
check "every request is refused (fails closed)" \
  "403" "$(via_caddy -o /dev/null -b session=sam "$ORIGIN/api/me")"

if ((failures > 0)); then
  echo "$failures check(s) failed. The API's log:"
  cat "$WORK/api.log"
  exit 1
fi
echo "All checks passed."
