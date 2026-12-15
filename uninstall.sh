#!/usr/bin/env bash
# Remove dsh-turn-guard from a dsh profile: drop its patch block and the link.
#
#   ./uninstall.sh               # profile "desktop"
#   ./uninstall.sh --profile tui
#   ./uninstall.sh --dry-run
set -euo pipefail

PROFILE="${DSH_PROFILE:-desktop}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
DRY_RUN=0
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="$(sed -n 's/^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -1)"

while [ $# -gt 0 ]; do
  case "$1" in
    --profile)   [ $# -ge 2 ] || { echo "install.sh: --profile needs a name" >&2; exit 2; }; PROFILE="$2"; shift 2 ;;
    --profile=*) PROFILE="${1#*=}"; shift ;;
    --dsh-home)  [ $# -ge 2 ] || { echo "install.sh: --dsh-home needs a path" >&2; exit 2; }; DSH_HOME="$2"; shift 2 ;;
    --dry-run)   DRY_RUN=1; shift ;;
    -h|--help)   sed -n '2,7p' "$0"; exit 0 ;;
    *)           echo "uninstall.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
PATCH="$PROFILE_DIR/cordis.patch.yml"

act() {
  if [ "$DRY_RUN" = 1 ]; then printf 'would  %s\n' "$*"; else "$@"; fi
}

if [ -f "$PATCH" ] && grep -q '^# >>> dsh-turn-guard' "$PATCH"; then
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would  unpatch %s\n' "$PATCH"
  else
    tmp="$(mktemp)"
    awk '
      /^# >>> dsh-turn-guard/ { skip = 1 }
      !skip { print }
      /^# <<< dsh-turn-guard/ { skip = 0 }
    ' "$PATCH" > "$tmp"
    cat "$tmp" > "$PATCH"
    rm -f "$tmp"
    # A comments-only file parses as a null document; the loader wants an array.
    if ! grep -qvE '^[[:space:]]*(#|$)' "$PATCH"; then
      printf '[]\n' >> "$PATCH"
    fi
    printf 'unpatch %s\n' "$PATCH"
  fi
else
  printf 'unpatch %s (no block)\n' "$PATCH"
fi

# Drop the dependency declaration the installer added, so pnpm and the
# application's patch-entry preflight stop seeing a package that is gone.
MANIFEST="$PROFILE_DIR/package.json"
if [ -f "$MANIFEST" ] && command -v jq >/dev/null 2>&1; then
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would  undeclare %s in %s\n' "$NAME" "$MANIFEST"
  else
    jq --arg name "$NAME" '.dependencies |= (if type == "object" then del(.[$name]) else . end)' \
      "$MANIFEST" > "$MANIFEST.tmp"
    mv "$MANIFEST.tmp" "$MANIFEST"
    printf 'undeclare %s\n' "$NAME"
  fi
fi

for link in "$PROFILE_DIR/node_modules/$NAME" "$DSH_HOME/profiles/node_modules/$NAME"; do
  if [ -L "$link" ]; then
    act rm -f "$link"
    printf 'unlink %s\n' "$link"
  fi
done

printf '\nRestart the "%s" profile to unload the plugin.\n' "$PROFILE"
