set -euo pipefail
release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag/wasm")
test "$(cat "$release/REVISION")" = "$revision"
ANTT="$release/support/antt"
test -x "$ANTT/target/debug/antt"
mkdir src
jq -n --arg std "$ANTT/lib" --arg native "$ANTT/lib/native" \
  '{name:"demo", mounts:{$std, $native}, "native-extensions":["nat"]}' > antt-project.json
