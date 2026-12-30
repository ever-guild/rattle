set -euo pipefail
release="${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag"
test "$(cat "$release/wasm/REVISION")" = "$revision"
unset RATTLE_WASM_STAGE
export PATH="$release/bin:$PATH"
cd credit
test "$(cat .rattle-version)" = "$tag"
rattle-wasm prove > prove.json
rattle-wasm verify > verify.json
digest=$(jq -er .module build.json)
printf '%s  %s\n' "$digest" .rattle-wasm/program.wasm | sha256sum --check --status
jq -es --arg digest "$digest" 'length == 2 and .[0] == .[1] and
  all(.[]; .module == $digest and .scope == "credit" and .proof == "unchecked")' prove.json verify.json > /dev/null
jq '{module, scope, proof}' verify.json
