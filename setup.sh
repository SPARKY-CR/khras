#!/usr/bin/env bash
# Khras setup (lite) — any system with bash + curl.
#
# Works in Termux (Android), Linux, macOS, and Windows via WSL or
# Git Bash. Needs only bash + curl plus a few coreutils
# (mktemp/chmod/rm/sleep). No git, no Node, no Python, no wrangler,
# nothing to install.
#
# What it does, in order:
#   1. Downloads the Khras Worker source (src/worker.js) from GitHub.
#   2. Asks for a least-privilege Cloudflare API token (hidden input;
#      never in argv, env, or shell history — it lives only in a private
#      temp dir that is deleted on exit).
#   3. Finds your account, checks the Worker name, registers a
#      workers.dev subdomain if the account has none.
#   4. Creates a Realtime SFU app + TURN key via the API.
#   5. Deploys the Worker + Durable Object migration + secrets with one
#      multipart API upload, enables the workers.dev route, verifies the
#      page that answers is really Khras, and prints your URL.
# If setup fails before the deploy succeeds, the SFU app / TURN key it
# created are deleted again (or their IDs printed for manual deletion).
#
# Token (the script prints and tries to open a ready-made token
# link with these permissions pre-selected before asking for it),
# least privilege, scoped to the single account:
#   - Workers Scripts: Edit
#   - Cloudflare Realtime: Edit   (shown as "Calls Write" in some UIs)
#   - Account Settings: Read
# The token is stored as a secret on your own Worker so updates need
# only the owner key printed at the end; delete it any time from the
# Worker's /update page or in the dashboard.
#
# One-line install (Termux / Linux / macOS / WSL / Git Bash):
#   curl -fsSL https://raw.githubusercontent.com/SPARKY-CR/khras/main/setup.sh -o setup.sh && bash setup.sh
#
# Env: CF_ACCOUNT_ID (if token sees several accounts),
#      KHRAS_WORKER_NAME (default khras),
#      KHRAS_WORKERS_SUBDOMAIN (only if the account has none yet),
#      KHRAS_SOURCE_URL (Worker source URL; default GitHub raw main).
# Flags: --dry-run · --self-test · --force (overwrite existing Worker).
set -euo pipefail
umask 077

API="https://api.cloudflare.com/client/v4"
WORKER_NAME="${KHRAS_WORKER_NAME:-khras}"
SOURCE_URL="${KHRAS_SOURCE_URL:-https://raw.githubusercontent.com/SPARKY-CR/khras/main/src/worker.js}"
COMPAT_DATE="2026-12-01"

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
# above always works by hand. Termux first, then desktop openers.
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

usage() {
  echo "Usage: bash setup.sh [--dry-run | --self-test] [--force]" >&2
  echo "Needs only bash + curl (Termux/Linux/macOS/WSL/Git Bash). Nothing to install." >&2
  echo "Env: CF_ACCOUNT_ID, KHRAS_WORKER_NAME (default khras)," >&2
  echo "     KHRAS_WORKERS_SUBDOMAIN, KHRAS_SOURCE_URL" >&2
  echo "The API token is pasted at the hidden prompt; never put it in" >&2
  echo "an environment variable or on a command line." >&2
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
    *) echo "Error: unknown flag: $arg" >&2; usage; exit 2 ;;
  esac
done

valid_worker_name() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$ ]]
}
valid_subdomain() { valid_worker_name "$1"; }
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

# Escape a value for a double-quoted curl config (-K) string.
curl_config_escape() {
  local v="$1"
  v=${v//\\/\\\\}
  v=${v//\"/\\\"}
  printf '%s' "$v"
}

# Escape a value for a JSON string (secrets go into deploy metadata).
json_escape() {
  local v="$1" out="" ch i code
  for ((i = 0; i < ${#v}; i++)); do
    ch=${v:i:1}
    case "$ch" in
      '\') out+='\\' ;;
      '"') out+='\"' ;;
      $'\n') out+='\n' ;;
      $'\r') out+='\r' ;;
      $'\t') out+='\t' ;;
      $'\b') out+='\b' ;;
      $'\f') out+='\f' ;;
      *)
        printf -v code '%d' "'$ch"
        if [ "$code" -lt 32 ]; then printf -v ch '\\u%04x' "$code"; fi
        out+="$ch" ;;
    esac
  done
  printf '%s' "$out"
}

# json_str BODY KEY — print the first "KEY":"value" string in BODY.
# Pure bash: enough for the flat fields this script reads (ids, secrets,
# subdomain, error message). Values with escaped quotes are unescaped
# for \" and \\ only; ids/secrets from Cloudflare contain neither.
json_str() {
  local body="$1" key="$2" re
  re="\"$key\"[[:space:]]*:[[:space:]]*\"((\\\\.|[^\"\\\\])*)\""
  if [[ "$body" =~ $re ]]; then
    local v="${BASH_REMATCH[1]}" out="" i ch
    for ((i = 0; i < ${#v}; i++)); do
      ch=${v:i:1}
      if [ "$ch" = '\' ] && [ $((i + 1)) -lt ${#v} ]; then
        i=$((i + 1)); ch=${v:i:1}
        case "$ch" in
          n) out+=$'\n' ;; r) out+=$'\r' ;; t) out+=$'\t' ;;
          b) out+=$'\b' ;; f) out+=$'\f' ;; *) out+="$ch" ;;
        esac
      else
        out+="$ch"
      fi
    done
    printf '%s' "$out"
  fi
}

# First present field among the given keys.
json_pick() {
  local body="$1"; shift
  local k v
  for k in "$@"; do
    v=$(json_str "$body" "$k")
    if [ -n "$v" ]; then printf '%s' "$v"; return 0; fi
  done
}

# All 32-hex account ids in a /accounts response, one per line.
parse_account_ids() {
  local rest="$1" re='"id"[[:space:]]*:[[:space:]]*"([0-9a-fA-F]{32})"'
  while [[ "$rest" =~ $re ]]; do
    printf '%s\n' "${BASH_REMATCH[1]}"
    rest="${rest#*"${BASH_REMATCH[0]}"}"
  done
}

account_listed() {
  local list="$1" want="$2" line
  while IFS= read -r line; do
    [ "$line" = "$want" ] && return 0
  done <<<"$list"
  return 1
}

page_has_khras_marker() {
  [[ "$1" == *"خراس — اتاق تماس گروهی"* ]]
}

worker_source_ok() {
  # A truncated download must be refused, not deployed: sentinels spread
  # through the file plus the end-of-source marker all have to be present.
  [[ "$1" == *"export class CallRoom"* && "$1" == *"export default"* &&
     "$1" == *"const E2EE_CORE_JS"* && "$1" == *"const APP_JS"* &&
     "$1" == *"const APP_CSS"* && "$1" == *"// KHRAS_SOURCE_END"* ]]
}

# build_metadata WITH_MIGRATION — deploy metadata JSON on stdout.
# Secrets are read from globals; caller redirects into the private
# temp dir. TURN bindings only when a usable TURN key exists.
build_metadata() {
  local with_migration="$1"
  printf '{"main_module":"worker.js","compatibility_date":"%s","bindings":[' "$COMPAT_DATE"
  printf '{"type":"durable_object_namespace","name":"ROOMS","class_name":"CallRoom"}'
  printf ',{"type":"secret_text","name":"SFU_APP_ID","text":"%s"}' "$(json_escape "$SFU_APP_ID")"
  printf ',{"type":"secret_text","name":"SFU_APP_SECRET","text":"%s"}' "$(json_escape "$SFU_APP_SECRET")"
  if [ -n "${TURN_KEY_ID:-}" ] && [ -n "${TURN_KEY_SECRET:-}" ]; then
    printf ',{"type":"secret_text","name":"TURN_KEY_ID","text":"%s"}' "$(json_escape "$TURN_KEY_ID")"
    printf ',{"type":"secret_text","name":"TURN_KEY_SECRET","text":"%s"}' "$(json_escape "$TURN_KEY_SECRET")"
  fi
  if [ -n "${OWNER_KEY_HASH:-}" ]; then
    printf ',{"type":"secret_text","name":"OWNER_KEY_HASH","text":"%s"}' "$OWNER_KEY_HASH"
    printf ',{"type":"secret_text","name":"CF_API_TOKEN","text":"%s"}' "$(json_escape "$TOKEN")"
    printf ',{"type":"secret_text","name":"CF_ACCOUNT_ID","text":"%s"}' "$(json_escape "$ACCOUNT_ID")"
  fi
  printf ']'
  if [ "$with_migration" = 1 ]; then
    printf ',"migrations":{"new_tag":"v1","new_sqlite_classes":["CallRoom"]}'
  fi
  printf '}'
}

if [ "$MODE" = "self-test" ]; then
  out=$(json_str '{"result":{"uid":"app123","secret":"s3cr3t"}}' uid)
  [ "$out" = "app123" ] || { echo "FAIL uid parse: $out"; exit 1; }
  out=$(json_pick '{"result":{"keyId":"k9","token":"t9"}}' uid id appId keyId)
  [ "$out" = "k9" ] || { echo "FAIL keyId parse: $out"; exit 1; }
  out=$(json_pick '{"result":{"keyId":"k9","token":"t9"}}' secret appSecret token key)
  [ "$out" = "t9" ] || { echo "FAIL token parse: $out"; exit 1; }
  out=$(json_str '{"result":{"subdomain":null}}' subdomain)
  [ -z "$out" ] || { echo "FAIL null subdomain: $out"; exit 1; }
  out=$(json_str '{"errors":[{"message":"bad \"thing\" here"}]}' message)
  [ "$out" = 'bad "thing" here' ] || { echo "FAIL message parse: $out"; exit 1; }
  ids=$(parse_account_ids '{"result":[{"id":"0123456789abcdef0123456789abcdef","name":"One"},{"id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","name":"Two"}]}')
  [ "$ids" = "$(printf '0123456789abcdef0123456789abcdef\naaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')" ] \
    || { echo "FAIL account ids: $ids"; exit 1; }
  account_listed "$ids" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
    || { echo "FAIL account_listed"; exit 1; }
  if account_listed "$ids" "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"; then
    echo "FAIL account_listed false positive"; exit 1
  fi
  valid_worker_name "khras" || { echo "FAIL name khras"; exit 1; }
  valid_worker_name "my-khras-2" || { echo "FAIL name my-khras-2"; exit 1; }
  for bad in "-khras" "khras-" "Khras" "khras_room" "khras room" ""; do
    if valid_worker_name "$bad"; then echo "FAIL bad name accepted: '$bad'"; exit 1; fi
  done
  valid_account_id "0123456789abcdef0123456789abcdef" || { echo "FAIL account id"; exit 1; }
  if valid_account_id "abc"; then echo "FAIL bad account id accepted"; exit 1; fi
  out=$(json_escape 'a"b\c')
  [ "$out" = 'a\"b\\c' ] || { echo "FAIL json escape: $out"; exit 1; }
  out=$(curl_config_escape 'tok"en\with')
  [ "$out" = 'tok\"en\\with' ] || { echo "FAIL curl escape: $out"; exit 1; }
  SFU_APP_ID="id1" SFU_APP_SECRET='s"1' TURN_KEY_ID="t1" TURN_KEY_SECRET="ts1"
  meta=$(build_metadata 1)
  case "$meta" in
    *'"main_module":"worker.js"'*'"durable_object_namespace"'*'"SFU_APP_SECRET","text":"s\"1"'*'"TURN_KEY_ID"'*'"new_sqlite_classes":["CallRoom"]'*) ;;
    *) echo "FAIL metadata with migration: $meta"; exit 1 ;;
  esac
  TURN_KEY_ID="" TURN_KEY_SECRET=""
  meta=$(build_metadata 0)
  case "$meta" in
    *TURN*|*migrations*) echo "FAIL metadata bare: $meta"; exit 1 ;;
  esac
  page_has_khras_marker '<title>خراس — اتاق تماس گروهی</title>' \
    || { echo "FAIL marker"; exit 1; }
  if page_has_khras_marker '<title>other</title>'; then
    echo "FAIL marker false positive"; exit 1
  fi
  worker_source_ok 'export class CallRoom {} export default {} const E2EE_CORE_JS=1; const APP_JS=1; const APP_CSS=1;
// KHRAS_SOURCE_END' \
    || { echo "FAIL source ok"; exit 1; }
  if worker_source_ok 'export class CallRoom {} export default {}'; then
    echo "FAIL truncated source accepted"; exit 1
  fi
  # No heavyweight tool may be invoked: phone-light means bash + curl.
  self_src=$(<"$0")
  for tool in python3 python node npx wrangler jq git; do
    if [[ "$self_src" == *$'\n'"$tool "* || "$self_src" == *$'\n'"$tool"$'\n'* ]]; then
      echo "FAIL forbidden tool invoked: $tool"; exit 1
    fi
  done

  [ "$(normalize_token '  Bearer tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx  ')" = \
      'tok_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' ] || { echo "FAIL normalize bearer"; exit 1; }
  [ -z "$(normalize_token 'tok en with spaces and length ok')" ] || {
    echo "FAIL normalize spaces accepted"; exit 1; }
  [ -z "$(normalize_token 'short')" ] || { echo "FAIL normalize short"; exit 1; }
  valid_resource_id "app-1_x" || { echo "FAIL resource id"; exit 1; }
  if valid_resource_id "../../workers/scripts/victim"; then
    echo "FAIL resource id traversal accepted"; exit 1; fi
  out=$(json_str '{"secret":"a\\\"b"}' secret)
  [ "$out" = 'a\"b' ] || { echo "FAIL unescape order: $out"; exit 1; }
  out=$(json_escape "$(printf 'a\bb\fc\001d')")
  [ "$out" = 'a\bb\fc\u0001d' ] || { echo "FAIL ctrl escape: $out"; exit 1; }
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
  exit 2
fi
case "$SOURCE_URL" in
  https://*) ;;
  *) echo "Error: KHRAS_SOURCE_URL must be an https:// URL." >&2; exit 2 ;;
esac
command -v curl >/dev/null || {
  echo "Error: curl is required (it ships with Termux by default)." >&2
  exit 1
}

if [ "$MODE" = "dry-run" ]; then
  cat <<EOF
[dry-run] Phone-light setup would do, in order (bash + curl only):
  0. print + try to open the ready-made token link (permissions pre-selected):
     $TOKEN_TEMPLATE_URL
  1. GET  $SOURCE_URL
                                              (download Worker source, check it is Khras)
  2. GET  $API/accounts                       (find your account; if several, ask / CF_ACCOUNT_ID)
  3. GET  $API/accounts/<id>/workers/scripts/$WORKER_NAME
                                              (if it exists: confirm overwrite, or --force)
     GET  $API/accounts/<id>/workers/subdomain
                                              (register one if the account has none)
  4. POST $API/accounts/<id>/calls/apps       {name: $WORKER_NAME}   -> SFU_APP_ID/SECRET
  5. POST $API/accounts/<id>/calls/turn_keys  {name: $WORKER_NAME}   -> TURN_KEY_ID/SECRET
  6. PUT  $API/accounts/<id>/workers/scripts/$WORKER_NAME
                                              (multipart: metadata with Durable Object
                                               binding + migration + secrets, worker.js)
  7. POST .../workers/scripts/$WORKER_NAME/subdomain {enabled:true}
     Verify https://$WORKER_NAME.<subdomain>.workers.dev answers 200
     with the Khras page marker, then print the URL.
  On failure before the deploy succeeds, the created SFU app / TURN key
  are deleted via the API (or their IDs printed for manual deletion).
  The token is read with hidden input and never put in argv or env.
No calls made, no secrets touched.
EOF
  exit 0
fi

ACCOUNT_ID="${CF_ACCOUNT_ID:-}"
unset CF_ACCOUNT_ID CLOUDFLARE_API_TOKEN CF_API_TOKEN || true
TOKEN=""
SFU_APP_ID="" SFU_APP_SECRET="" TURN_KEY_ID="" TURN_KEY_SECRET=""
TMP_DIR="" DEPLOYED=0 DEPLOY_STARTED=0

# api_raw METHOD PATH [JSON] — sets API_CODE/API_BODY; nonzero only on
# network failure. Auth comes from a curl config file inside the private
# temp dir (-K file), so the token is never in curl's argv.
API_CODE="" API_BODY=""
api_raw() {
  local method="$1" path="$2" body="${3:-}" out
  local -a args=(-sS --connect-timeout 10 --max-time 60 -X "$method" "$API$path"
    -H "Content-Type: application/json" -w $'\n%{http_code}')
  if [ -n "$body" ]; then
    args+=(--data "$body")
  fi
  if ! out=$(curl -K "$TMP_DIR/auth.cfg" "${args[@]}"); then
    API_CODE="000" API_BODY=""
    return 1
  fi
  API_CODE="${out##*$'\n'}"
  API_BODY="${out%$'\n'*}"
}

print_api_error() {
  local method="$1" path="$2" code="$3" body="$4" msg
  echo "Error: Cloudflare API $method $path failed (HTTP $code)." >&2
  msg=$(json_str "$body" message)
  [ -n "$msg" ] && echo "  Cloudflare says: $msg" >&2
  if [ "$code" = 401 ] || [ "$code" = 403 ]; then
    echo "  This usually means the token is wrong, expired, or missing a permission." >&2
    echo "  It needs: Workers Scripts: Edit, Cloudflare Realtime: Edit, Account Settings: Read." >&2
  fi
}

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

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  if [ "$rc" -ne 0 ] && [ -n "$ACCOUNT_ID" ] && [ -n "$TMP_DIR" ] && \
     { [ -n "$SFU_APP_ID" ] || [ -n "$TURN_KEY_ID" ]; }; then
    if [ "$DEPLOYED" = 1 ]; then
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
  [ -n "$TMP_DIR" ] && rm -rf "$TMP_DIR"
  if [ -n "$TOKEN" ] && [ "${DEPLOYED:-0}" != 1 ]; then
    echo "Reminder: setup did not finish; delete the API token in the" >&2
    echo "Cloudflare dashboard (My Profile -> API Tokens)." >&2
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

TMP_DIR=$(mktemp -d)
chmod 700 "$TMP_DIR"

echo "1/7 Downloading the Khras Worker source…"
if ! curl -fsSL --proto '=https' --proto-redir '=https' \
     --connect-timeout 10 --max-time 60 \
     "$SOURCE_URL" -o "$TMP_DIR/worker.js"; then
  echo "Error: could not download $SOURCE_URL" >&2
  exit 1
fi
src_check=$(<"$TMP_DIR/worker.js")
if ! worker_source_ok "$src_check"; then
  echo "Error: downloaded source does not look like the Khras Worker." >&2
  echo "Refusing to deploy it. Source: $SOURCE_URL" >&2
  exit 1
fi
unset src_check
echo "   Source OK."

token_template_help
open_token_page
printf "Paste your Cloudflare API token (hidden): "
read -rs TOKEN; echo
TOKEN=$(normalize_token "$TOKEN")
[ -n "$TOKEN" ] || {
  echo "That does not look like a Cloudflare API token; copy it again." >&2
  echo "(No spaces inside; do not paste the whole dashboard page.)" >&2
  exit 1; }
printf 'header = "Authorization: Bearer %s"\n' \
  "$(curl_config_escape "$TOKEN")" > "$TMP_DIR/auth.cfg"
chmod 600 "$TMP_DIR/auth.cfg"

echo "2/7 Finding your Cloudflare account…"
accounts_body=$(api GET "/accounts?per_page=50") || {
  echo "Could not read accounts. Check the token (see the error above)." >&2; exit 1; }
accounts=$(parse_account_ids "$accounts_body")
unset accounts_body
[ -n "$accounts" ] || {
  echo "The token cannot see any account. Check its permissions (see header)." >&2; exit 1; }

if [ -n "$ACCOUNT_ID" ]; then
  acct_count=0
  while IFS= read -r _line; do acct_count=$((acct_count + 1)); done <<<"$accounts"
  if ! account_listed "$accounts" "$ACCOUNT_ID" && [ "$acct_count" -lt 50 ]; then
    echo "Error: CF_ACCOUNT_ID is not among the accounts this token can see." >&2
    exit 1
  fi
else
  count=0
  while IFS= read -r _line; do count=$((count + 1)); done <<<"$accounts"
  if [ "$count" -eq 1 ]; then
    ACCOUNT_ID="$accounts"
  else
    echo "This token can see $count accounts (ids):"
    n=0
    while IFS= read -r line; do
      n=$((n + 1)); echo "  $n. $line"
    done <<<"$accounts"
    if [ -t 0 ]; then
      printf "Which account number should Khras deploy to? "
      read -r choice
      ACCOUNT_ID=""
      if [[ "$choice" =~ ^[0-9]{1,9}$ ]]; then
        want=$((10#$choice)); n=0
        while IFS= read -r line; do
          n=$((n + 1))
          [ "$n" = "$want" ] && ACCOUNT_ID="$line"
        done <<<"$accounts"
      fi
      if [ -z "$ACCOUNT_ID" ] && account_listed "$accounts" "$choice"; then
        ACCOUNT_ID="$choice"
      fi
      [ -n "$ACCOUNT_ID" ] || { echo "No valid account chosen." >&2; exit 1; }
    else
      echo "Error: several accounts and no terminal to ask on." >&2
      echo "Re-run with CF_ACCOUNT_ID=<one of the ids above>." >&2
      exit 1
    fi
  fi
fi
valid_account_id "$ACCOUNT_ID" || {
  echo "Error: account id is not a Cloudflare account ID. Refusing." >&2; exit 1; }
echo "   Account: $ACCOUNT_ID"

echo "3/7 Checking the Worker name and workers.dev subdomain…"
WORKER_EXISTS=0
if ! api_raw GET "/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME"; then
  echo "Error: could not reach the Cloudflare API (network problem?)." >&2
  exit 1
fi
case "$API_CODE" in
  404) echo "   Worker name '$WORKER_NAME' is free." ;;
  200)
    WORKER_EXISTS=1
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
  200) SUBDOMAIN=$(json_str "$API_BODY" subdomain) ;;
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
      SUBDOMAIN=$(json_str "$API_BODY" subdomain)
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

echo "4/7 Creating Realtime SFU app…"
sfu_body=$(api POST "/accounts/$ACCOUNT_ID/calls/apps" \
  "{\"name\":\"$WORKER_NAME\"}") || sfu_body=""
SFU_APP_ID=$(json_pick "$sfu_body" uid id appId keyId)
SFU_APP_SECRET=$(json_pick "$sfu_body" secret appSecret token key)
unset sfu_body
if ! valid_resource_id "$SFU_APP_ID"; then
  # Oversized/unusable id: the app was still created. Keep a safe-charset
  # id so cleanup deletes it instead of orphaning it silently.
  case "$SFU_APP_ID" in *[!A-Za-z0-9_-]*) SFU_APP_ID="" ;; esac
  SFU_APP_SECRET=""
fi
[ -n "$SFU_APP_ID" ] && [ -n "$SFU_APP_SECRET" ] || {
  echo "SFU app creation failed. Token needs Cloudflare Realtime: Edit (see error above)." >&2
  exit 1; }

echo "5/7 Creating TURN key (optional fallback)…"
turn_body=$(api POST "/accounts/$ACCOUNT_ID/calls/turn_keys" \
  "{\"name\":\"$WORKER_NAME\"}") || turn_body=""
TURN_KEY_ID=$(json_pick "$turn_body" keyId uid id appId)
TURN_KEY_SECRET=$(json_pick "$turn_body" token secret appSecret key)
unset turn_body
if ! valid_resource_id "$TURN_KEY_ID"; then
  case "$TURN_KEY_ID" in *[!A-Za-z0-9_-]*) TURN_KEY_ID="" ;; esac
  TURN_KEY_SECRET=""
fi
if [ -n "$TURN_KEY_ID" ] && [ -z "$TURN_KEY_SECRET" ]; then
  echo "   TURN key response had no secret — deleting it, continuing STUN-only."
  if api DELETE "/accounts/$ACCOUNT_ID/calls/turn_keys/$TURN_KEY_ID" \
       >/dev/null 2>&1; then
    TURN_KEY_ID=""
  else
    echo "   Could not delete TURN key $TURN_KEY_ID — delete it in the" >&2
    echo "   dashboard (Realtime) so it does not linger." >&2
  fi
  TURN_KEY_SECRET=""
elif [ -z "$TURN_KEY_ID" ]; then
  echo "   TURN key failed — continuing STUN-only (calls still work on most networks)."
  TURN_KEY_ID=""; TURN_KEY_SECRET=""
fi

# Owner key: shown once; only its hash + the setup token (as secrets on
# the owner's own Worker) are stored, so updates need only the owner key.
OWNER_KEY="" OWNER_KEY_HASH=""
if command -v base64 >/dev/null 2>&1 && [ -r /dev/urandom ]; then
  _raw=$(head -c 24 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')
  if [ -n "$_raw" ]; then
    if command -v sha256sum >/dev/null 2>&1; then
      OWNER_KEY="khras-owner-$_raw"
      OWNER_KEY_HASH=$(printf 'khras-owner-key:%s' "$OWNER_KEY" | sha256sum | cut -d' ' -f1)
    elif command -v shasum >/dev/null 2>&1; then
      OWNER_KEY="khras-owner-$_raw"
      OWNER_KEY_HASH=$(printf 'khras-owner-key:%s' "$OWNER_KEY" | shasum -a 256 | cut -d' ' -f1)
    elif command -v openssl >/dev/null 2>&1; then
      OWNER_KEY="khras-owner-$_raw"
      OWNER_KEY_HASH=$(printf 'khras-owner-key:%s' "$OWNER_KEY" | openssl dgst -sha256 | sed 's/.*= //')
    fi
  fi
fi
echo "6/7 Deploying the Worker with its secrets…"
deploy_once() {
  local with_migration="$1" out
  build_metadata "$with_migration" > "$TMP_DIR/metadata.json"
  chmod 600 "$TMP_DIR/metadata.json"
  if ! out=$(curl -K "$TMP_DIR/auth.cfg" -sS --connect-timeout 10 --max-time 120 \
       -X PUT "$API/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME" \
       -F "metadata=@$TMP_DIR/metadata.json;type=application/json" \
       -F "worker.js=@$TMP_DIR/worker.js;type=application/javascript+module" \
       -w $'\n%{http_code}'); then
    API_CODE="000" API_BODY=""
    return 1
  fi
  API_CODE="${out##*$'\n'}"
  API_BODY="${out%$'\n'*}"
  [ "$API_CODE" -ge 200 ] 2>/dev/null && [ "$API_CODE" -lt 300 ] 2>/dev/null
}

DEPLOY_STARTED=1
# New Worker: include the Durable Object migration. Existing Worker:
# its migration already ran, so omit it first; if that is rejected
# (e.g. overwriting a Worker that never had the class), retry the
# other way once.
if [ "$WORKER_EXISTS" = 1 ]; then first_migration=0; else first_migration=1; fi
if deploy_once "$first_migration"; then
  DEPLOYED=1
else
  first_code="$API_CODE" first_body="$API_BODY"
  echo "   First deploy attempt failed (HTTP $first_code); retrying…" >&2
  if [ "$first_migration" = 1 ]; then second_migration=0; else second_migration=1; fi
  if deploy_once "$second_migration"; then
    DEPLOYED=1
  else
    print_api_error PUT "/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME" \
      "$API_CODE" "$API_BODY"
    echo "   (First attempt: HTTP $first_code — $(json_str "$first_body" message))" >&2
    exit 1
  fi
fi
echo "   Deployed, secrets set with the deploy."
if [ -n "$OWNER_KEY" ]; then
  echo "Owner key (shown only once; keep it, needed for updates): $OWNER_KEY"
  echo "The setup token is stored on your Worker for updates; delete it"
  echo "any time from the Worker's /update page."
echo "WARNING: owner panel default login is admin / khras — open /owner"
echo "and change it immediately; first login forces the change and no"
echo "other panel action works until you do."
fi

echo "7/7 Verifying the workers.dev route…"
route_ok=1
api POST "/accounts/$ACCOUNT_ID/workers/scripts/$WORKER_NAME/subdomain" \
  '{"enabled":true}' >/dev/null || route_ok=0

URL="https://$WORKER_NAME.$SUBDOMAIN.workers.dev"
if [ "$route_ok" = 1 ]; then
  verified=0 code="000" saw_wrong_page=0
  for _ in 1 2 3 4 5; do
    out=$(curl -sS --connect-timeout 5 --max-time 10 -w $'\n%{http_code}' "$URL/" 2>/dev/null) || out=$'\n000'
    code="${out##*$'\n'}"
    body="${out%$'\n'*}"
    if [ "$code" = 200 ]; then
      if page_has_khras_marker "$body"; then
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
