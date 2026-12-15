#!/usr/bin/env bash
# Install dsh-turn-guard into a dsh profile: link this checkout into the
# profile's module root as `dsh-turn-guard`, then add one loader row to the
# profile patch.
#
#   ./install.sh                 # profile "desktop"
#   ./install.sh --profile tui
#   ./install.sh --dry-run       # print the actions, change nothing
#
# Idempotent: a second run re-points the link and leaves the patch alone.
# Restart dsh afterwards; the loader reads the patch at boot.
set -euo pipefail

PROFILE="${DSH_PROFILE:-desktop}"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
DRY_RUN=0
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NAME="$(sed -n 's/^[[:space:]]*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$ROOT/package.json" | head -1)"
[ -n "$NAME" ] || { echo "install.sh: no package name in $ROOT/package.json" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --profile)   [ $# -ge 2 ] || { echo "install.sh: --profile needs a name" >&2; exit 2; }; PROFILE="$2"; shift 2 ;;
    --profile=*) PROFILE="${1#*=}"; shift ;;
    --dsh-home)  [ $# -ge 2 ] || { echo "install.sh: --dsh-home needs a path" >&2; exit 2; }; DSH_HOME="$2"; shift 2 ;;
    --dry-run)   DRY_RUN=1; shift ;;
    -h|--help)   sed -n '2,11p' "$0"; exit 0 ;;
    *)           echo "install.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

PROFILE_DIR="$DSH_HOME/profiles/$PROFILE"
PATCH="$PROFILE_DIR/cordis.patch.yml"

[ -d "$PROFILE_DIR" ] || {
  echo "install.sh: no profile at $PROFILE_DIR" >&2
  echo "           available: $(ls "$DSH_HOME/profiles" 2>/dev/null | tr '\n' ' ')" >&2
  exit 1
}

act() {
  if [ "$DRY_RUN" = 1 ]; then printf 'would  %s\n' "$*"; else "$@"; fi
}

# A profile with its own node_modules resolves plugins there; one without falls
# back to the shared profiles/node_modules.
if [ -d "$PROFILE_DIR/node_modules" ]; then
  MODULES="$PROFILE_DIR/node_modules"
else
  MODULES="$DSH_HOME/profiles/node_modules"
  act mkdir -p "$MODULES"
fi

act ln -sfn "$ROOT" "$MODULES/$NAME"
printf 'link   %s -> %s\n' "$MODULES/$NAME" "$ROOT"

# Node resolves an import from the importing file's realpath, so this checkout
# cannot see the profile's node_modules even once linked. Link the harness
# packages its source imports beside it.
for dep in $(grep -rhoE "from '@deepseek-ai/[a-z0-9-]+'" "$ROOT/index.js" "$ROOT/src" 2>/dev/null |
  sed -E "s|from '@deepseek-ai/([a-z0-9-]+)'|\1|" | sort -u); do
  if [ -d "$MODULES/@deepseek-ai/$dep" ]; then
    act mkdir -p "$ROOT/node_modules/@deepseek-ai"
    act ln -sfn "$MODULES/@deepseek-ai/$dep" "$ROOT/node_modules/@deepseek-ai/$dep"
    printf 'deps   %s -> @deepseek-ai/%s\n' "$NAME" "$dep"
  else
    printf 'warn   %s imports @deepseek-ai/%s, absent from %s\n' "$NAME" "$dep" "$MODULES" >&2
  fi
done

# The desktop application's patch-entry preflight refuses an inserted row whose
# package is not a dependency of the profile — PATCH_LAYER_ENTRY_UNRESOLVED with
# "declared": false. A node_modules symlink alone is not enough.
MANIFEST="$PROFILE_DIR/package.json"
if [ -f "$MANIFEST" ]; then
  if command -v jq >/dev/null 2>&1; then
    act cp -a "$MANIFEST" "$MANIFEST.bak-$(date +%Y%m%d-%H%M%S)"
    if [ "$DRY_RUN" = 1 ]; then
      printf 'would  declare %s in %s\n' "$NAME" "$MANIFEST"
    else
      jq --arg name "$NAME" --arg spec "link:$ROOT" \
        '.dependencies = ((.dependencies // {}) + {($name): $spec})' "$MANIFEST" > "$MANIFEST.tmp"
      mv "$MANIFEST.tmp" "$MANIFEST"
      printf 'declare %s -> link:%s\n' "$NAME" "$ROOT"
    fi
  else
    printf 'skip   declare %s (jq missing; add "link:%s" to %s dependencies)\n' "$NAME" "$ROOT" "$MANIFEST"
  fi
fi

if [ -f "$PATCH" ] && grep -q '^# >>> dsh-turn-guard' "$PATCH"; then
  printf 'patch  %s (row already present)\n' "$PATCH"
else
  if [ "$DRY_RUN" = 1 ]; then
    printf 'would  patch %s\n' "$PATCH"
  else
    # A template profile ships `[]` as its whole document. Appending a list
    # after it is a second YAML document, which the loader rejects with
    # "end of the stream or a document separator is expected" — drop it first.
    if [ -f "$PATCH" ] && grep -qx '\[\]' "$PATCH"; then
      sed -i '/^\[\]$/d' "$PATCH"
    fi
    cat >> "$PATCH" <<YAML

# >>> dsh-turn-guard ─────────────────────────────────────────────────────────
# Completion discipline: a delivery contract, a turn gate over the agent's own
# todo list, and steering that joins the plan instead of replacing it.
# Remove this block (or run uninstall.sh) to return to the stock behaviour.
- insert:
    - id: turn-guard
      name: $NAME
      config:
        remindersMax: 3
# <<< dsh-turn-guard ─────────────────────────────────────────────────────────
YAML
    printf 'patch  %s\n' "$PATCH"
  fi
fi

# Fail here rather than at boot: a patch list must be one YAML document.
if [ "$DRY_RUN" = 0 ] && command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' 2>/dev/null; then
  python3 - "$PATCH" <<'PY' || exit 1
import sys
import yaml

yaml.SafeLoader.add_constructor('tag:yaml.org,2002:js', lambda loader, node: None)
path = sys.argv[1]
try:
    with open(path, encoding='utf-8') as handle:
        rows = yaml.safe_load(handle)
except Exception as error:
    print(f"install.sh: {path}: {error}", file=sys.stderr)
    raise SystemExit(1)
if rows is not None and not isinstance(rows, list):
    print(f"install.sh: {path}: expected a top-level array", file=sys.stderr)
    raise SystemExit(1)
PY
fi

printf '\nRestart the "%s" profile to load the plugin.\n' "$PROFILE"
