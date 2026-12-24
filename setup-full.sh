#!/usr/bin/env bash
# Khras full setup (git clone + Node/wrangler route).
# The lite route for any bash+curl system is setup.sh.
#
# Creates a Cloudflare Realtime SFU app + TURN key, deploys the Worker,
# sets the secrets, verifies the workers.dev route answers with the Khras
# page, and prints your call-room URL. Nothing is stored on disk and no
# secret is ever printed. If setup fails before the Worker is deployed, the
# SFU app / TURN key it created are deleted again (or their IDs printed).
#
# You need a Cloudflare API token with only these account permissions
# (least privilege — the script prints and tries to open a ready-made
# token link with these permissions pre-selected before asking for it):
#   - Workers Scripts: Edit
#   - Cloudflare Realtime: Edit   (shown as "Calls Write" in some UIs)
#   - Account Settings: Read
# Scope the token to the single account you deploy to. It is stored as a
# secret on your own Worker so updates need only the owner key printed at
# the end; delete it any time from the Worker's /update page.
# Then run:  ./setup-full.sh     (paste the token when asked — input is hidden;
# never put the token in an environment variable or on a command line, where
# other processes and shell history can see it)
# If your token can see several accounts, pick one with CF_ACCOUNT_ID=<id>
# or answer the prompt. Worker name: KHRAS_WORKER_NAME=<name> (default khras).
# If the account has no workers.dev subdomain yet, the script registers one:
# it asks, or uses KHRAS_WORKERS_SUBDOMAIN=<name> when set.
#
# Flags: --dry-run (print the steps, call nothing) · --self-test (offline
# tests) · --force (overwrite an existing Worker with the same name without
# asking; without it, an existing name needs confirmation)
set -euo pipefail
umask 077
cd "$(dirname "$0")"
# Refuse to run from the wrong tree (e.g. a symlink in another folder):
# deploying whatever wrangler.toml happens to be there would be a surprise.
if [ ! -f src/worker.js ] || [ ! -f wrangler.toml ]; then
  echo "Error: run setup-full.sh from a Khras clone (src/worker.js and" >&2
  echo "wrangler.toml not found next to it). For a one-file install use" >&2
  echo "setup.sh instead (bash + curl only)." >&2
  exit 1
fi
# A truncated clone must be refused before anything is created/deployed.
for marker in "export class CallRoom" "export default" "const E2EE_CORE_JS" \
              "const APP_JS" "const APP_CSS" "// KHRAS_SOURCE_END"; do
  if ! grep -qF "$marker" src/worker.js; then
    echo "Error: src/worker.js looks truncated (missing: $marker)." >&2
    echo "Re-clone the repository and run setup again." >&2
    exit 1
  fi
done

API="https://api.cloudflare.com/client/v4"

# Ready-made token page: exactly the least-privilege permissions below,
# pre-selected (same link as the in-worker setup page). The user still
# scopes it to the one account and gives it the shortest expiry.
TOKEN_TEMPLATE_URL='https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22b711942448db4b0aace44d1312f9fdb0%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22read%22%7D%5D&name=Khras%20setup'

token_template_help() {
  echo "Create the Cloudflare API token here (permissions pre-selected:"
  echo "Workers Scripts: Edit + Calls: Edit + Account Settings: Read):"
  echo "$TOKEN_TEMPLATE_URL"
  echo "Scope it to this one account only. It is stored on your Worker for updates; delete it any time from /update."
  echo "Delete it after setup; Khras does not need it to run."
}

# Best-effort browser open; failure is never fatal — the printed link
# above always works by hand. Termux first on phones, then desktop.
open_token_page() {
  local opener
  for opener in termux-open-url xdg-open open; do
    if command -v "$opener" >/dev/null 2>&1; then
      echo "Trying to open that link in your browser…"
      "$opener" "$TOKEN_TEMPLATE_URL" >/dev/null 2>&1 || true
      return 0
    fi
  done
  echo "Open the link above in your browser, create the token, then"
  echo "come back here and paste it."
}
WORKER_NAME="${KHRAS_WORKER_NAME:-khras}"
# Pinned so a setup run never silently executes whatever wrangler is newest.
WRANGLER_VERSION="4.176.0"

usage() {
  echo "Usage: ./setup-full.sh [--dry-run | --self-test] [--force]" >&2
  echo "Env: CF_ACCOUNT_ID (if token sees several accounts)," >&2
  echo "     KHRAS_WORKER_NAME (default: khras)," >&2
  echo "     KHRAS_WORKERS_SUBDOMAIN (only if the account has none yet)" >&2
  echo "The API token is pasted at the hidden prompt; do not put it in env/argv." >&2
}

MODE="run"
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run|--self-test)
      if [ "$MODE" != "run" ]; then
        echo "Error: give only one of --dry-run / --self-test." >&2; usage; exit 2
      fi
      MODE="${arg#--}"
      ;;
    --force) FORCE=1 ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "Error: unknown flag: $arg" >&2; usage; exit 2
      ;;
  esac
done

# Cloudflare Worker names and workers.dev subdomains: lowercase letters,
# digits, hyphens; must not start or end with a hyphen; 1-63 chars.
valid_worker_name() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]]
}
valid_subdomain() { valid_worker_name "$1"; }

# Cloudflare account IDs are 32 hex characters.
valid_account_id() {
  [[ "$1" =~ ^[0-9a-fA-F]{32}$ ]]
}

# Normalize a pasted token: trim CR/space, optional "Bearer " prefix and
# surrounding quotes (common copy accidents), then enforce the same shape
# the in-worker setup page accepts. Prints nothing on bad shape.
normalize_token() {
  local v="$1"
  v=${v%$'\r'}
  v=${v#"${v%%[![:space:]]*}"}; v=${v%"${v##*[![:space:]]}"}
  case "$v" in [Bb]earer\ *) v=${v#* };; esac
  v=${v#"${v%%[![:space:]]*}"}
  case "$v" in \"*\"|\'*\') v=${v:1:${#v}-2};; esac
  if [[ "$v" =~ ^[A-Za-z0-9._-]{20,200}$ ]]; then printf '%s' "$v"; fi
}
valid_resource_id() { [[ "$1" =~ ^[A-Za-z0-9_-]{1,128}$ ]]; }

# Is $2 one of the account IDs listed (tab-separated) in $1? Fixed-string,
# whole-line match: an ID containing regex characters must match literally.
account_listed() {
  printf '%s\n' "$1" | cut -f1 | grep -qxF "$2"
}

# Quote a value for the dotenv-style secrets file so spaces, quotes, $ and
# backslashes in a secret can never break out of their line.
quote_env_value() {
  local v="$1"
  v=${v//\\/\\\\}
  v=${v//\"/\\\"}
  v=${v//\$/\\\$}
  v=${v//\`/\\\`}
  printf '"%s"' "$v"
}

# Escape a value for a double-quoted curl config (-K) string.
curl_config_escape() {
  local v="$1"
  v=${v//\\/\\\\}
  v=${v//\"/\\\"}
  printf '%s' "$v"
}

# The Authorization header as a curl config on stdout. api() pipes this to
# `curl -K -`, so the token travels on stdin — never in curl's argv, where
# any local user could read it from the process list.
auth_config() {
  printf 'header = "Authorization: Bearer %s"\n' "$(curl_config_escape "$TOKEN")"
}

# Does stdin look like the Khras room page? (Guards against "verified" when
# the URL answers 200 with some other Worker's page.)
page_has_khras_marker() {
  grep -qF 'خراس — اتاق تماس گروهی'
}

# Extract id/secret fields from a Cloudflare API JSON response on stdin.
# Prints "<id> <secret>" or nothing. Field names vary by endpoint version.
parse_id_secret() {
  python3 -c '
import json, sys
try:
    r = json.load(sys.stdin).get("result") or {}
except Exception:
    sys.exit(0)
def pick(*keys):
    for k in keys:
        if isinstance(r, dict) and r.get(k):
            return str(r[k])
    return ""
import re
i = pick("uid", "id", "appId", "keyId")
s = pick("secret", "appSecret", "token", "key")
if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", i):
    # Oversized safe-charset id: keep it (without the secret) so cleanup
    # deletes the created resource instead of orphaning it silently.
    if re.fullmatch(r"[A-Za-z0-9_-]+", i):
        s = ""
    else:
        i, s = "", ""
if any(ord(c) < 33 or ord(c) == 127 for c in s):
    s = ""  # unusable secret; id still printed so cleanup can delete it
# Print the id even without a secret: the resource was created, and cleanup
# needs its id to delete it instead of orphaning it.
if i:
    print(i, s)
'
}

# Print one "<id>\t<name>" line per account in a /accounts response.
parse_accounts() {
  python3 -c '
import json, sys
try:
    r = json.load(sys.stdin).get("result") or []
except Exception:
    sys.exit(0)
import re
for a in r:
    if isinstance(a, dict) and re.fullmatch(r"[0-9a-fA-F]{32}", str(a.get("id") or "")):
        # Account names are attacker-controlled text: strip controls/tabs/
        # newlines so a name cannot forge extra account lines or escapes.
        name = "".join(c if 32 <= ord(c) != 127 else " "
                       for c in str(a.get("name") or ""))
        print(str(a["id"]) + "\t" + name)
'
}

# Print result.subdomain from a /workers/subdomain response (may be empty).
parse_subdomain() {
  python3 -c '
import json, sys
try:
    r = json.load(sys.stdin).get("result") or {}
except Exception:
    sys.exit(0)
if isinstance(r, dict) and r.get("subdomain"):
    print(str(r["subdomain"]))
'
}

if [ "$MODE" = "self-test" ]; then
  command -v python3 >/dev/null || { echo "python3 is required"; exit 1; }
  out=$(echo '{"result":{"uid":"app123","secret":"s3cr3t"}}' | parse_id_secret)
  [ "$out" = "app123 s3cr3t" ] || { echo "FAIL sfu parse: $out"; exit 1; }
  out=$(echo '{"result":{"keyId":"k9","token":"t9"}}' | parse_id_secret)
  [ "$out" = "k9 t9" ] || { echo "FAIL turn parse: $out"; exit 1; }
  out=$(echo '{"result":{"uid":"app123"}}' | parse_id_secret)
  [ "$out" = "app123 " ] || { echo "FAIL id-only parse: '$out'"; exit 1; }
  out=$(echo '{"success":false,"errors":[{"message":"nope"}]}' | parse_id_secret)
  [ -z "$out" ] || { echo "FAIL error parse: $out"; exit 1; }
  out=$(echo '{"result":[{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"One"},{"id":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","name":"Two"}]}' | parse_accounts)
  [ "$out" = "$(printf 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\tOne\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\tTwo')" ] || { echo "FAIL accounts parse: $out"; exit 1; }
  out=$(echo '{"result":{"subdomain":"myname"}}' | parse_subdomain)
  [ "$out" = "myname" ] || { echo "FAIL subdomain parse: $out"; exit 1; }
  out=$(echo '{"result":{"subdomain":null}}' | parse_subdomain)
  [ -z "$out" ] || { echo "FAIL null subdomain parse: $out"; exit 1; }
  valid_worker_name "khras" || { echo "FAIL name khras"; exit 1; }
  valid_worker_name "my-khras-2" || { echo "FAIL name my-khras-2"; exit 1; }
  for bad in "-khras" "khras-" "Khras" "khras_room" "khras room" "" \
             "$(printf 'a%.0s' $(seq 1 64))"; do
    if valid_worker_name "$bad"; then echo "FAIL bad name accepted: '$bad'"; exit 1; fi
    if valid_subdomain "$bad"; then echo "FAIL bad subdomain accepted: '$bad'"; exit 1; fi
  done
  valid_account_id "0123456789abcdef0123456789abcdef" || { echo "FAIL account id"; exit 1; }
  valid_account_id "0123456789ABCDEF0123456789ABCDEF" || { echo "FAIL account id upper"; exit 1; }
  for bad in "abc" "0123456789abcdef0123456789abcdeg" \
             "0123456789abcdef0123456789abcdef00" "" "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"; do
    if valid_account_id "$bad"; then echo "FAIL bad account id accepted: '$bad'"; exit 1; fi
  done
  # Account matching is literal: "a.c" must not match the listed "abc".
  accounts=$(printf 'abc\tOne\na.c\tTwo')
  account_listed "$accounts" "a.c" || { echo "FAIL literal account match"; exit 1; }
  if account_listed "$(printf 'abc\tOne')" "a.c"; then
    echo "FAIL regex account match accepted"; exit 1
  fi
  out=$(quote_env_value 'a"b$c\d`e')
  [ "$out" = '"a\"b\$c\\d\`e"' ] || { echo "FAIL quote: $out"; exit 1; }
  # Token goes to curl via config stdin, escaped; never in argv.
  TOKEN='tok"en\with$chars'
  out=$(auth_config)
  [ "$out" = 'header = "Authorization: Bearer tok\"en\\with$chars"' ] || {
    echo "FAIL auth config: $out"; exit 1; }
  TOKEN=""
  if grep -qE 'args\+?=\([^)]*Authorization' "$0"; then
    echo "FAIL token header found in curl argv construction"; exit 1
  fi
  if grep 'CF_API_TOKEN[=]' "$0" | grep -vq "printf 'CF_API_TOKEN="; then
    echo "FAIL header still suggests token in env"; exit 1
  fi
  echo '<title>خراس — اتاق تماس گروهی</title>' | page_has_khras_marker || {
    echo "FAIL marker not detected"; exit 1; }
  if echo '<title>some other worker</title>' | page_has_khras_marker; then
    echo "FAIL marker false positive"; exit 1
  fi

  [ "$(normalize_token 'Bearer tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')" = \
      'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' ] || { echo "FAIL normalize bearer"; exit 1; }
  [ -z "$(normalize_token 'has spaces in it for sure ok')" ] || {
    echo "FAIL normalize spaces accepted"; exit 1; }
  out=$(printf '%s' '{"result":[{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"x\nbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\tFake\u001b[31m"}]}' | parse_accounts)
  [ "$(printf '%s\n' "$out" | wc -l)" = 1 ] || { echo "FAIL account name injection: $out"; exit 1; }
  out=$(echo '{"result":{"uid":"../../victim","secret":"s"}}' | parse_id_secret)
  [ -z "$out" ] || { echo "FAIL traversal id accepted: $out"; exit 1; }
  # Token template link: exact least-privilege permissions pre-selected,
  # help prints it, and the browser-open attempt is best-effort.
  case "$TOKEN_TEMPLATE_URL" in
    *'permissionGroupKeys='*'e086da7e2179491d91ee5f35b3ca210a'*'edit'*'b711942448db4b0aace44d1312f9fdb0'*'edit'*'c1fde68c7bcc44588cbb6ddbc16d6480'*'read'*'name=Khras%20setup'*) ;;
    *) echo "FAIL token template url: $TOKEN_TEMPLATE_URL"; exit 1 ;;
  esac
  out=$(token_template_help)
  case "$out" in
    *"$TOKEN_TEMPLATE_URL"*) ;;
    *) echo "FAIL token help does not print link"; exit 1 ;;
  esac
  OPENED_URL=""
  termux-open-url() { OPENED_URL="$1"; }
  open_token_page >/dev/null
  [ "$OPENED_URL" = "$TOKEN_TEMPLATE_URL" ] || {
    echo "FAIL token page not opened: $OPENED_URL"; exit 1; }
  termux-open-url() { return 1; }
  open_token_page >/dev/null || { echo "FAIL opener failure fatal"; exit 1; }
  unset -f termux-open-url
  echo "SELF-TEST OK"
  exit 0
fi

if ! valid_worker_name "$WORKER_NAME"; then
  echo "Error: invalid worker name '$WORKER_NAME'." >&2
  echo "Use lowercase letters, digits and hyphens (not first/last), max 63 chars." >&2
  exit 2
fi
if [ -n "${CF_ACCOUNT_ID:-}" ] && ! valid_account_id "$CF_ACCOUNT_ID"; then
  echo "Error: CF_ACCOUNT_ID is not a Cloudflare account ID (32 hex characters)." >&2
  exit 2
fi
if [ -n "${KHRAS_WORKERS_SUBDOMAIN:-}" ] && \
   ! valid_subdomain "$KHRAS_WORKERS_SUBDOMAIN"; then
  echo "Error: invalid KHRAS_WORKERS_SUBDOMAIN '$KHRAS_WORKERS_SUBDOMAIN'." >&2
  echo "Use lowercase letters, digits and hyphens (not first/last), max 63 chars." >&2
  exit 2
fi

# Fail before asking for a token or calling any API if the toolchain is absent.
for tool in python3 curl node npx; do
  command -v "$tool" >/dev/null || {
    echo "Error: '$tool' is required but not found in PATH." >&2
    [ "$tool" = node ] || [ "$tool" = npx ] && \
      echo "Install Node.js (which provides node and npx), then re-run ./setup-full.sh" >&2
    exit 1
  }
done

if [ "$MODE" = "dry-run" ]; then
  cat <<EOF
[dry-run] Would do, in order:
  0. npx --yes wrangler@$WRANGLER_VERSION --version   (warm the npx cache BEFORE any token is read)
     print + try to open the ready-made token link (permissions pre-selected):
     $TOKEN_TEMPLATE_URL
  1. GET  $API/accounts                       (find your account; if several, ask / CF_ACCOUNT_ID)
  2. GET  $API/accounts/<id>/workers/scripts/$WORKER_NAME
                                              (if it exists: confirm overwrite, or --force)
     GET  $API/accounts/<id>/workers/subdomain
                                              (register one if the account has none)
  3. POST $API/accounts/<id>/calls/apps       {name: $WORKER_NAME}   -> SFU_APP_ID/SECRET
  4. POST $API/accounts/<id>/calls/turn_keys  {name: $WORKER_NAME}   -> TURN_KEY_ID/SECRET
  5. npx --yes wrangler@$WRANGLER_VERSION deploy --name $WORKER_NAME --secrets-file <tmp>
  6. Enable the workers.dev route and verify https://$WORKER_NAME.<subdomain>.workers.dev
     answers 200 with the Khras page marker.
  On failure before the deploy succeeds, the created SFU app / TURN key are
  deleted via the API (or their IDs printed for manual deletion).
No calls made, no secrets touched.
EOF
  exit 0
fi

# Capture anything token-like from the environment and remove it, so child
# processes (npx cache warm-up, python, curl) never inherit it. The token
# itself is asked for at a hidden prompt below; an env token still works for
# automation but is deliberately not suggested anywhere.
TOKEN="${CF_API_TOKEN:-}"
ACCOUNT_ID="${CF_ACCOUNT_ID:-}"
unset CF_API_TOKEN CF_ACCOUNT_ID CLOUDFLARE_API_TOKEN || true

SFU_APP_ID="" TURN_KEY_ID="" SECRETS_DIR="" DEPLOYED=0 DEPLOY_STARTED=0
cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  [ -n "$SECRETS_DIR" ] && rm -rf "$SECRETS_DIR"
  if [ "$rc" -ne 0 ] && [ -n "$ACCOUNT_ID" ] && \
     { [ -n "$SFU_APP_ID" ] || [ -n "$TURN_KEY_ID" ]; }; then
    if [ "$DEPLOYED" = 1 ]; then
      # The Worker is live and using these; deleting them would break it.
      echo "Note: the Worker deployed, so its SFU app / TURN key were kept:" >&2
      [ -n "$SFU_APP_ID" ] && echo "  SFU_APP_ID=$SFU_APP_ID" >&2
      [ -n "$TURN_KEY_ID" ] && echo "  TURN_KEY_ID=$TURN_KEY_ID" >&2
    else
      echo "Cleaning up what this run created…" >&2
      if [ "$DEPLOY_STARTED" = 1 ]; then
        echo "Note: the deploy had started, so a partial Worker '$WORKER_NAME'" >&2
        echo "may exist in the dashboard; check/delete it there if unwanted." >&2
      fi
      if [ -n "$TURN_KEY_ID" ]; then
        if api DELETE "/accounts/$ACCOUNT_ID/calls/turn_keys/$TURN_KEY_ID" \
             >/dev/null 2>&1; then
          echo "  Deleted TURN key $TURN_KEY_ID." >&2
        else
          echo "  Could not delete TURN key $TURN_KEY_ID — delete it in the" >&2
          echo "  dashboard (Realtime) so it does not linger." >&2
        fi
      fi
      if [ -n "$SFU_APP_ID" ]; then
        if api DELETE "/accounts/$ACCOUNT_ID/calls/apps/$SFU_APP_ID" \
             >/dev/null 2>&1; then
          echo "  Deleted SFU app $SFU_APP_ID." >&2
        else
          echo "  Could not delete SFU app $SFU_APP_ID — delete it in the" >&2
          echo "  dashboard (Realtime) so it does not linger." >&2
        fi
      fi
    fi
  fi
  if [ -n "$TOKEN" ] && [ "${DEPLOYED:-0}" != 1 ]; then
    echo "Reminder: setup did not finish; delete the API token in the" >&2
    echo "Cloudflare dashboard (My Profile -> API Tokens)." >&2
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Warm the npx cache BEFORE the token is read or placed in any environment:
# downloading/executing the wrangler package must not happen with a live
# token in reach. The deploy later reuses this cache.
if [ -n "$TOKEN" ]; then
  TOKEN=$(normalize_token "$TOKEN")
  [ -n "$TOKEN" ] || { echo "Error: token from environment has a bad shape." >&2; exit 1; }
fi
echo "Preparing wrangler@$WRANGLER_VERSION (npx cache)…"
if ! npx --yes "wrangler@$WRANGLER_VERSION" --version >/dev/null; then
  echo "Error: could not download/run wrangler via npx (network problem?)." >&2
  exit 1
fi

if [ -z "$TOKEN" ]; then
  token_template_help
  open_token_page
  printf "Paste your Cloudflare API token (hidden): "
  read -rs TOKEN; echo
  TOKEN=$(normalize_token "$TOKEN")
fi
[ -n "$TOKEN" ] || {
  echo "That does not look like a Cloudflare API token; copy it again." >&2
  exit 1; }

# api_raw METHOD PATH [JSON] — sets API_CODE/API_BODY, returns nonzero only
# on a network failure. The token goes to curl on stdin via -K (config),
# never in argv. Timeouts keep a stuck connection from hanging setup.
API_CODE="" API_BODY=""
api_raw() {
  local method="$1" path="$2" body="${3:-}" out
  local -a args=(-sS --connect-timeout 10 --max-time 30 -X "$method" "$API$path"
    -H "Content-Type: application/json" -w $'\n%{http_code}')
  if [ -n "$body" ]; then
    args+=(--data "$body")
  fi
  if ! out=$(auth_config | curl -K - "${args[@]}"); then
    API_CODE="000" API_BODY=""
    return 1
  fi
  API_CODE="${out##*$'\n'}"
  API_BODY="${out%$'\n'*}"
}

print_api_error() {
  local method="$1" path="$2" code="$3" body="$4"
  echo "Error: Cloudflare API $method $path failed (HTTP $code)." >&2
  printf '%s' "$body" | python3 -c '
import json, sys
try:
    for e in json.load(sys.stdin).get("errors") or []:
        if isinstance(e, dict) and e.get("message"):
            print("  Cloudflare says: " + str(e["message"]), file=sys.stderr)
except Exception:
    pass
' || true
  if [ "$code" = 401 ] || [ "$code" = 403 ]; then
    echo "  This usually means the token is wrong, expired, or missing a permission." >&2
    echo "  It needs: Workers Scripts: Edit, Cloudflare Realtime: Edit, Account Settings: Read." >&2
  fi
}

# api METHOD PATH [JSON] — prints the response body on a 2xx. Any non-2xx
# (including redirects) is a failure: prints Cloudflare's own error messages
# (never the token) to stderr and returns nonzero. No curl -f: that would
# swallow the error body that explains what went wrong.
api() {
  local method="$1" path="$2" body="${3:-}"
  if ! api_raw "$method" "$path" "$body"; then
    echo "Error: could not reach the Cloudflare API (network problem?)." >&2
    return 1
  fi
  if [ "$API_CODE" -lt 200 ] 2>/dev/null || [ "$API_CODE" -ge 300 ] 2>/dev/null || \
     [[ "$API_BODY" =~ \"success\"[[:space:]]*:[[:space:]]*false ]]; then
    print_api_error "$method" "$path" "$API_CODE" "$API_BODY"
    return 1
  fi
  printf '%s' "$API_BODY"
}

echo "1/6 Finding your Cloudflare account…"
accounts=$(api GET "/accounts?per_page=50" | parse_accounts) || {
  echo "Could not read accounts. Check the token (see the error above)." >&2; exit 1; }
[ -n "$accounts" ] || {
  echo "The token cannot see any account. Check its permissions (see header)." >&2; exit 1; }

if [ -n "$ACCOUNT_ID" ]; then
  acct_count=$(printf '%s\n' "$accounts" | wc -l)
  if ! account_listed "$accounts" "$ACCOUNT_ID" && [ "$acct_count" -lt 50 ]; then
    echo "Error: CF_ACCOUNT_ID=$ACCOUNT_ID is not among the accounts this token can see:" >&2
    printf '%s\n' "$accounts" | while IFS=$'\t' read -r id name; do
      echo "  $id  $name" >&2
    done
    exit 1
  fi
else
  count=$(printf '%s\n' "$accounts" | wc -l)
  if [ "$count" -eq 1 ]; then
    ACCOUNT_ID=$(printf '%s\n' "$accounts" | cut -f1)
  else
    echo "This token can see $count accounts:"
    printf '%s\n' "$accounts" | nl -w2 -s'. ' | \
      while IFS=$'\t' read -r num_id name; do echo "  $num_id  $name"; done
    if [ -t 0 ]; then
      printf "Which account number should Khras deploy to? "
      read -r choice
      ACCOUNT_ID=""
      if [[ "$choice" =~ ^[0-9]{1,9}$ ]] && [ "$((10#$choice))" -ge 1 ] && \
         [ "$((10#$choice))" -le "$count" ]; then
        ACCOUNT_ID=$(printf '%s\n' "$accounts" | sed -n "$((10#$choice))p" | cut -f1 || true)
      fi
      # Also accept a pasted account id instead of a number.
      if [ -z "${ACCOUNT_ID:-}" ] && account_listed "$accounts" "$choice"; then
        ACCOUNT_ID="$choice"
      fi
      [ -n "${ACCOUNT_ID:-}" ] || { echo "No valid account chosen." >&2; exit 1; }
    else
      echo "Error: several accounts and no terminal to ask on." >&2
      echo "Re-run with CF_ACCOUNT_ID=<one of the ids above>." >&2
      exit 1
    fi
  fi
fi
if ! valid_account_id "$ACCOUNT_ID"; then
  echo "Error: account id '$ACCOUNT_ID' is not a Cloudflare account ID" >&2
  echo "(32 hex characters). Refusing to continue." >&2
  exit 1
fi
echo "   Account: $ACCOUNT_ID"

echo "2/6 Checking the Worker name and workers.dev subdomain…"
if ! api_raw GET "/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME"; then
  echo "Error: could not reach the Cloudflare API (network problem?)." >&2
  exit 1
fi
case "$API_CODE" in
  404) echo "   Worker name '$WORKER_NAME' is free." ;;
  200)
    if [ "$FORCE" = 1 ]; then
      echo "   Worker '$WORKER_NAME' already exists; --force given, overwriting."
    elif [ -t 0 ]; then
      echo "   Worker '$WORKER_NAME' already exists in this account."
      echo "   Deploying will replace its code and secrets."
      printf "   Overwrite it? [y/N] "
      read -r answer
      case "$answer" in
        y|Y|yes|YES) ;;
        *) echo "Aborted. Pick another name with KHRAS_WORKER_NAME=<name>." >&2; exit 1 ;;
      esac
    else
      echo "Error: Worker '$WORKER_NAME' already exists in this account." >&2
      echo "Re-run with --force to overwrite it, or KHRAS_WORKER_NAME=<other>." >&2
      exit 1
    fi
    ;;
  *)
    print_api_error GET "/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME" \
      "$API_CODE" "$API_BODY"
    exit 1
    ;;
esac

SUBDOMAIN=""
if ! api_raw GET "/accounts/$ACCOUNT_ID/workers/subdomain"; then
  echo "Error: could not reach the Cloudflare API (network problem?)." >&2
  exit 1
fi
case "$API_CODE" in
  200) SUBDOMAIN=$(printf '%s' "$API_BODY" | parse_subdomain) ;;
  404) SUBDOMAIN="" ;;
  *)
    print_api_error GET "/accounts/$ACCOUNT_ID/workers/subdomain" \
      "$API_CODE" "$API_BODY"
    exit 1
    ;;
esac
if [ -n "$SUBDOMAIN" ] && ! valid_subdomain "$SUBDOMAIN"; then
  echo "Error: Cloudflare returned an invalid workers.dev subdomain." >&2
  exit 1
fi
if [ -n "$SUBDOMAIN" ]; then
  echo "   workers.dev subdomain: $SUBDOMAIN"
else
  echo "   This account has no workers.dev subdomain yet; registering one."
  candidate="${KHRAS_WORKERS_SUBDOMAIN:-}"
  attempt=0
  while [ -z "$SUBDOMAIN" ]; do
    attempt=$((attempt + 1))
    if [ -z "$candidate" ]; then
      if [ -t 0 ]; then
        printf "   Choose a subdomain (https://%s.<subdomain>.workers.dev): " "$WORKER_NAME"
        read -r candidate
      else
        echo "Error: no workers.dev subdomain and no terminal to ask on." >&2
        echo "Re-run with KHRAS_WORKERS_SUBDOMAIN=<name>, or register one in" >&2
        echo "the dashboard (Workers & Pages) first." >&2
        exit 1
      fi
    fi
    if ! valid_subdomain "$candidate"; then
      echo "   '$candidate' is not valid: lowercase letters, digits, hyphens" >&2
      echo "   (not first/last), max 63 chars." >&2
      candidate=""
      [ "$attempt" -ge 3 ] && { echo "Giving up." >&2; exit 1; }
      continue
    fi
    if ! api_raw PUT "/accounts/$ACCOUNT_ID/workers/subdomain" \
         "{\"subdomain\":\"$candidate\"}"; then
      echo "Error: could not reach the Cloudflare API (network problem?)." >&2
      exit 1
    fi
    if [ "$API_CODE" -ge 200 ] 2>/dev/null && [ "$API_CODE" -lt 300 ] 2>/dev/null; then
      SUBDOMAIN=$(printf '%s' "$API_BODY" | parse_subdomain)
      [ -n "$SUBDOMAIN" ] || SUBDOMAIN="$candidate"
      echo "   Registered workers.dev subdomain: $SUBDOMAIN"
    else
      print_api_error PUT "/accounts/$ACCOUNT_ID/workers/subdomain" \
        "$API_CODE" "$API_BODY"
      echo "   (The name may already be taken by another account.)" >&2
      candidate=""
      if [ "$attempt" -ge 3 ] || [ ! -t 0 ]; then
        echo "Error: could not register a workers.dev subdomain." >&2
        echo "Register one in the dashboard (Workers & Pages), then re-run." >&2
        exit 1
      fi
    fi
  done
fi

echo "3/6 Creating Realtime SFU app…"
sfu_out=$(api POST "/accounts/$ACCOUNT_ID/calls/apps" "{\"name\":\"$WORKER_NAME\"}" | parse_id_secret) || sfu_out=""
read -r SFU_APP_ID SFU_APP_SECRET <<<"${sfu_out:-}"
[ -n "${SFU_APP_ID:-}" ] && [ -n "${SFU_APP_SECRET:-}" ] || {
  echo "SFU app creation failed. Token needs Cloudflare Realtime: Edit (see error above)." >&2
  exit 1; }

echo "4/6 Creating TURN key (optional fallback)…"
turn_out=$(api POST "/accounts/$ACCOUNT_ID/calls/turn_keys" "{\"name\":\"$WORKER_NAME\"}" | parse_id_secret) || turn_out=""
read -r TURN_KEY_ID TURN_KEY_SECRET <<<"${turn_out:-}"
if [ -n "${TURN_KEY_ID:-}" ] && [ -z "${TURN_KEY_SECRET:-}" ]; then
  echo "   TURN key response had no secret — deleting it, continuing STUN-only."
  if api DELETE "/accounts/$ACCOUNT_ID/calls/turn_keys/$TURN_KEY_ID" \
       >/dev/null 2>&1; then
    TURN_KEY_ID=""
  else
    echo "   Could not delete TURN key $TURN_KEY_ID — delete it in the" >&2
    echo "   dashboard (Realtime) so it does not linger." >&2
  fi
  TURN_KEY_SECRET=""
elif [ -z "${TURN_KEY_ID:-}" ]; then
  echo "   TURN key failed — continuing STUN-only (calls still work on most networks)."
  TURN_KEY_ID=""; TURN_KEY_SECRET=""
fi

echo "5/6 Deploying the Worker with its secrets…"
# wrangler.toml declares required secrets, so a first deploy must carry
# them in a secrets file (secret put only works on an existing Worker).
# The file lives in a private temp dir and is deleted on exit (cleanup trap).
for v in "$SFU_APP_ID" "$SFU_APP_SECRET" "$TURN_KEY_ID" "$TURN_KEY_SECRET"; do
  case "$v" in
    *$'\n'*|*$'\r'*) echo "Error: a secret contains a newline; refusing to write it." >&2; exit 1 ;;
  esac
done
OWNER_KEY=$(python3 -c 'import secrets;print("khras-owner-"+secrets.token_urlsafe(24))')
OWNER_KEY_HASH=$(python3 -c 'import hashlib,sys;print(hashlib.sha256(("khras-owner-key:"+sys.argv[1]).encode()).hexdigest())' "$OWNER_KEY")
SECRETS_DIR=$(mktemp -d)
chmod 700 "$SECRETS_DIR"
{
  printf 'SFU_APP_ID=%s\n' "$(quote_env_value "$SFU_APP_ID")"
  printf 'SFU_APP_SECRET=%s\n' "$(quote_env_value "$SFU_APP_SECRET")"
  [ -n "$TURN_KEY_ID" ] && [ -n "$TURN_KEY_SECRET" ] && \
    printf 'TURN_KEY_ID=%s\n' "$(quote_env_value "$TURN_KEY_ID")"
  [ -n "$TURN_KEY_SECRET" ] && \
    printf 'TURN_KEY_SECRET=%s\n' "$(quote_env_value "$TURN_KEY_SECRET")"
  printf 'OWNER_KEY_HASH=%s\n' "$(quote_env_value "$OWNER_KEY_HASH")"
  printf 'CF_API_TOKEN=%s\n' "$(quote_env_value "$TOKEN")"
  printf 'CF_ACCOUNT_ID=%s\n' "$(quote_env_value "$ACCOUNT_ID")"
} > "$SECRETS_DIR/secrets.env"
chmod 600 "$SECRETS_DIR/secrets.env"
# The token enters an environment only here, for wrangler itself, from the
# already-warmed npx cache.
DEPLOY_STARTED=1
CLOUDFLARE_API_TOKEN="$TOKEN" CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID" \
  npx --yes "wrangler@$WRANGLER_VERSION" deploy --name "$WORKER_NAME" \
    --secrets-file "$SECRETS_DIR/secrets.env"
DEPLOYED=1
echo "   Deployed, secrets set with the deploy."
echo "Owner key (shown only once; keep it, needed for updates): $OWNER_KEY"
echo "The setup token is stored on your Worker for updates; delete it"
echo "any time from the Worker's /update page."
echo "WARNING: owner panel default login is admin / khras — open /owner"
echo "and change it immediately; first login forces the change and no"
echo "other panel action works until you do."

echo "6/6 Verifying the workers.dev route…"
# Make sure the workers.dev route is on (first deploy can otherwise 404
# with error 1042 until the route propagates), then prove the page that
# answers is actually Khras, not just any 200.
route_ok=1
api POST "/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME/subdomain" \
  '{"enabled":true}' >/dev/null || route_ok=0

URL="https://$WORKER_NAME.$SUBDOMAIN.workers.dev"
if [ "$route_ok" = 1 ]; then
  # The route can take a few seconds to propagate; retry briefly.
  verified=0 code="000" saw_wrong_page=0
  for _ in 1 2 3 4 5; do
    out=$(curl -sS --connect-timeout 5 --max-time 10 -w $'\n%{http_code}' "$URL/" 2>/dev/null) || out=$'\n000'
    code="${out##*$'\n'}"
    body="${out%$'\n'*}"
    if [ "$code" = 200 ]; then
      if printf '%s' "$body" | page_has_khras_marker; then
        verified=1; break
      fi
      saw_wrong_page=1
    fi
    sleep 3
  done
  if [ "$verified" = 1 ]; then
    echo
    echo "Done! Your Khras is live:"
    echo "  $URL"
    echo "Open it, create a room, send the link to your friends."
    exit 0
  fi
  if [ "$saw_wrong_page" = 1 ]; then
    echo "Warning: $URL answers HTTP 200 but the page is not Khras" >&2
    echo "(no Khras marker). Something else is serving that name; check" >&2
    echo "Workers & Pages -> $WORKER_NAME in the Cloudflare dashboard." >&2
  else
    echo "Warning: the Worker deployed, but $URL did not answer with HTTP 200 yet" >&2
    echo "(last status: ${code:-unknown}). The route may still be propagating;" >&2
    echo "wait a minute and open the URL. If it still fails, check the Worker in" >&2
    echo "the Cloudflare dashboard (Workers & Pages -> $WORKER_NAME)." >&2
  fi
  exit 1
fi

echo "Warning: the Worker deployed, but its workers.dev route could not be" >&2
echo "enabled, so there is no confirmed URL to print. Check Workers & Pages ->" >&2
echo "$WORKER_NAME in the Cloudflare dashboard and enable its workers.dev route" >&2
echo "(expected URL: $URL)." >&2
exit 1
