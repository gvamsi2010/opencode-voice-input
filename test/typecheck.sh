#!/bin/zsh
# Typechecks the plugin against a local opencode checkout's real plugin types.
# Usage: OPENCODE_SRC=/path/to/opencode zsh test/typecheck.sh
set -euo pipefail
cd "${0:A:h}/.."
: "${OPENCODE_SRC:?Set OPENCODE_SRC to an opencode checkout with bun install done}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/tsconfig.json" <<EOF
{
  "extends": "$PWD/tsconfig.json",
  "compilerOptions": {
    "typeRoots": ["$OPENCODE_SRC/node_modules/@types"],
    "paths": {
      "@opencode/plugin/tui": ["$OPENCODE_SRC/packages/plugin/src/tui/index.ts"],
      "*": ["$OPENCODE_SRC/packages/tui/node_modules/*", "$OPENCODE_SRC/node_modules/*"]
    }
  },
  "include": ["$PWD/src", "$PWD/test/unit"]
}
EOF
"$OPENCODE_SRC/node_modules/.bin/tsc" -p "$tmp/tsconfig.json"
echo "typecheck ok"
