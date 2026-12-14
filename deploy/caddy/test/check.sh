#!/usr/bin/env bash
# Checks deploy/caddy/nextreception.caddy against a real Caddy and the real
# API: forged identity headers never reach the API, kiosk routes and email
# links skip the sign-in but not the proxy secret, and the API refuses
# anything that skips Caddy. A second copy of the block, in front of an echo of the headers it
# receives, shows exactly what Caddy forwards. Run from the repo root after
# `pnpm install`:
#
#   deploy/caddy/test/check.sh
#
# It also holds the live updates stream open through Caddy for
# STREAM_CHECK_SECONDS (28 by default, for one heartbeat). Set it to 610 to
# hold it ten minutes, past Node's five-minute requestTimeout (lead 1):
#
#   STREAM_CHECK_SECONDS=610 deploy/caddy/test/check.sh
#
# Needs Docker (for Caddy, on the host network) and curl. Uses local ports
# 13000 (the API), 13001 (the echo), 15844 (the stand-in SSO service) and
# 18443 (Caddy).
set -euo pipefail

CADDY_IMAGE="caddy:2.11.4@sha256:0c994536bddb66445885237f1a5dcc1916bccea922661c76b4e9fc24061f9b52"
CONTAINER="nextreception-caddy-check"
SECRET="$(openssl rand -hex 32)"
ORIGIN="https://reception.example.org:18443"
WORK="$(mktemp -d)"
API_PID=""
STREAM_CHECK_SECONDS="${STREAM_CHECK_SECONDS:-28}"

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
# The same block under another name, in front of the echo.
sed -e 's/^reception\.example\.org {/echo.example.org {/' \
  -e 's/127\.0\.0\.1:5844/127.0.0.1:15844/' \
  -e 's/127\.0\.0\.1:3020/127.0.0.1:13001/' \
  deploy/caddy/nextreception.caddy >"$WORK/echo-site.caddy"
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
import /work/echo-site.caddy
import /work/stand-in-sso.caddy

# The echo: the headers the API would have been given.
http://:13001 {
	bind 127.0.0.1
	respond "for={header.X-Forwarded-For} secret={header.X-Proxy-Secret} email={header.X-User-Email}"
}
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
mkdir "$WORK/files"
(
  cd apps/api
  PORT=13000 LOG_LEVEL=warn DATABASE_FILE="$WORK/nextreception.db" \
    AUTH_EMAIL_HEADER=X-User-Email AUTH_NAME_HEADER=X-User-Name \
    ADMIN_EMAILS=admin@example.org PUBLIC_ORIGIN="$ORIGIN" \
    PROXY_SECRET="$SECRET" ORGANISATION_NAME="Example Org" \
    HRT_URL=http://127.0.0.1:9 HRT_API_KEY="$(openssl rand -hex 24)" \
    EMAIL_DOMAIN=example.org FILES_DIR="$WORK/files" \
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

# Through the copy in front of the echo: the status, then what it echoed.
via_echo() {
  local path="${*: -1}" out
  out="$(curl -sk --resolve echo.example.org:18443:127.0.0.1 \
    -w ' %{http_code}' "${@:1:$#-1}" "https://echo.example.org:18443$path")"
  echo "${out##* } ${out% *}"
}

# The rest of /api/me for staff who aren't admins, as the check's new
# database has none of HRT's people and no sites.
NOBODY_ELSE='"isAdmin":false,"hasSiteRole":false,"personId":null,"siteId":null,"sites":[]}'

echo "Through Caddy"
check "signed out: redirected to the SSO login" \
  "302" "$(via_caddy -o /dev/null "$ORIGIN/api/me")"
check "signed out with forged identity headers: still redirected" \
  "302" "$(via_caddy -o /dev/null -H 'X-User-Email: admin@example.org' \
    "$ORIGIN/api/me")"
check "signed in: the API sees who it is" \
  "200 {\"email\":\"sam.example@example.org\",\"name\":\"Sam Example\",$NOBODY_ELSE" \
  "$(via_caddy -b session=sam "$ORIGIN/api/me")"
check "signed in with forged email and name: the API sees the real ones" \
  "200 {\"email\":\"sam.example@example.org\",\"name\":\"Sam Example\",$NOBODY_ELSE" \
  "$(via_caddy -b session=sam -H 'X-User-Email: admin@example.org' \
    -H 'X-User-Name: Forged Name' "$ORIGIN/api/me")"
check "a forged name the SSO service doesn't send is dropped" \
  "200 {\"email\":\"alex.example@example.org\",\"name\":null,$NOBODY_ELSE" \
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

echo "Kiosk routes, through Caddy"
check "pairing needs no sign-in, and reaches the API with the secret" \
  "400" "$(via_caddy -o /dev/null -X POST -H 'Content-Type: application/json' \
    -d '{"code":"000000"}' "$ORIGIN/api/kiosk/pair")"
check "a kiosk route without a device token is the API's to refuse" \
  '401 {"error":{"code":"unauthenticated","message":"Kiosk routes need a device token."}}' \
  "$(via_caddy "$ORIGIN/api/kiosk/check-in" | sed 's/,"requestId":"[^"]*"//')"
check "in capitals, it's still a kiosk route, to Caddy and the API alike" \
  "401" "$(via_caddy -o /dev/null "$ORIGIN/API/KIOSK/check-in")"
check "a path that cleans to a staff route still needs a sign-in" \
  "302" "$(via_caddy -o /dev/null --path-as-is "$ORIGIN/api/kiosk/../me")"
check "a staff route dressed up as a kiosk route gets no identity" \
  "401" "$(via_caddy -o /dev/null --path-as-is \
    -H 'X-User-Email: admin@example.org' "$ORIGIN/api/me/../kiosk/x")"
check "Caddy forwards the client's address and its secret, and no identity" \
  "200 for=127.0.0.1 secret=$SECRET email=" \
  "$(via_echo -H 'X-Forwarded-For: 203.0.113.9' -H 'X-Proxy-Secret: forged' \
    -H 'X-User-Email: admin@example.org' /api/kiosk/pair)"

echo "Email links, through Caddy"
# A well-formed token that no link has: the API's "doesn't work" page.
LINK="$ORIGIN/links/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
check "opening a link needs no sign-in: the API's page answers" \
  "404 text/html; charset=utf-8" \
  "$(curl -sk --resolve reception.example.org:18443:127.0.0.1 -o /dev/null \
    -w '%{http_code} %{content_type}' "$LINK")"
check "its button's form reaches the API too" \
  "404" "$(via_caddy -o /dev/null -X POST \
    -H 'Content-Type: application/x-www-form-urlencoded' -d '' "$LINK")"
check "in capitals, it's still a link, to Caddy and the API alike" \
  "404" "$(via_caddy -o /dev/null \
    "$ORIGIN/LINKS/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")"
check "a path that only starts like one still needs a sign-in" \
  "302" "$(via_caddy -o /dev/null "$ORIGIN/linksx")"
check "a path that cleans to a staff route still needs a sign-in" \
  "302" "$(via_caddy -o /dev/null --path-as-is "$ORIGIN/links/../api/me")"
check "so does one with its dots encoded" \
  "302" "$(via_caddy -o /dev/null --path-as-is "$ORIGIN/links/%2e%2e/api/me")"
check "a staff route dressed up as a link gets no identity" \
  "401" "$(via_caddy -o /dev/null --path-as-is \
    -H 'X-User-Email: admin@example.org' "$ORIGIN/api/me/../../links/x")"
check "Caddy forwards a link with its secret and no identity, even signed in" \
  "200 for=127.0.0.1 secret=$SECRET email=" \
  "$(via_echo -b session=sam -H 'X-Proxy-Secret: forged' \
    -H 'X-User-Email: admin@example.org' /links/x)"

echo "The live updates stream, through Caddy (${STREAM_CHECK_SECONDS}s)"
# Each line as it arrives, after the moment it did. curl gives up after
# STREAM_CHECK_SECONDS (exit 28) if nothing closed the stream first.
started="$EPOCHREALTIME"
set +e
curl -sk --http2 --no-buffer --resolve reception.example.org:18443:127.0.0.1 \
  -b session=sam -D "$WORK/stream-headers" --max-time "$STREAM_CHECK_SECONDS" \
  "$ORIGIN/api/events" |
  while IFS= read -r line; do
    if [[ -n "$line" ]]; then echo "$EPOCHREALTIME $line"; fi
  done >"$WORK/stream"
stream_exit="${PIPESTATUS[0]}"
set -e
check "it comes to the browser over HTTP/2" \
  "HTTP/2 200" "$(head -n 1 "$WORK/stream-headers" | tr -d '\r' | sed 's/ *$//')"
check "as an event stream" \
  "content-type: text/event-stream; charset=utf-8" \
  "$(grep -i '^content-type:' "$WORK/stream-headers" | tr -d '\r' |
    tr '[:upper:]' '[:lower:]')"
check "it says it's ready at once: Caddy doesn't hold it back" \
  "event: ready, within a second" \
  "$(awk -v s="$started" 'NR == 1 {
    printf "%s %s, %s", $2, $3, ($1 - s < 1 ? "within a second" : "after " $1 - s "s")
  }' "$WORK/stream")"
# One every 25 seconds after it's ready, each within a second of its time.
check "a heartbeat comes every 25 seconds, as it's sent" \
  "$((STREAM_CHECK_SECONDS / 25)) heartbeat(s), none late" \
  "$(awk '
    NR == 1 { ready = $1 }
    $3 == "heartbeat" {
      n++
      late = $1 - ready - 25 * n
      if (late > 1 || late < -1) bad = bad " #" n " off by " late "s"
    }
    END { printf "%d heartbeat(s), %s", n, (bad == "" ? "none late" : bad) }
  ' "$WORK/stream")"
check "it stays open until the browser leaves" \
  "28" "$stream_exit"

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
