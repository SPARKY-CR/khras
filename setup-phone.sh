#!/usr/bin/env bash
# Khras lite setup — old name, kept as a thin alias so existing links
# and commands keep working. The real script is setup.sh (it runs
# on any system with bash + curl: Termux, Linux, macOS, WSL, Git Bash).
#
#   curl -fsSL https://raw.githubusercontent.com/SPARKY-CR/khras/main/setup-phone.sh -o setup-phone.sh && bash setup-phone.sh
set -euo pipefail
umask 077

# In a cloned repo, hand straight over to the sibling script.
DIR="$(cd "$(dirname "$0")" 2>/dev/null && pwd || echo .)"
if [ -f "$DIR/setup.sh" ]; then
  exec bash "$DIR/setup.sh" "$@"
fi

# Downloaded alone: fetch the real script next to this one and run it.
command -v curl >/dev/null 2>&1 || { echo "curl is required" >&2; exit 1; }
TMP="$(mktemp "${TMPDIR:-/tmp}/khras-setup.XXXXXX.sh")"
trap 'rm -f "$TMP"' EXIT
curl -fsSL "https://raw.githubusercontent.com/SPARKY-CR/khras/main/setup.sh" -o "$TMP"
bash "$TMP" "$@"
