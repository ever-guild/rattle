set -euo pipefail
release="${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag"
test -x "$release/bin/rattle-wasm"
test "$(cat "$release/wasm/REVISION")" = "$revision"
unset RATTLE_WASM_STAGE
export PATH="$release/bin:$PATH"
mkdir credit
cd credit
cp "$release"/wasm/examples/credit/{main.rt,ffi.json,main.mjs} .
printf '%s\n' "$tag" > .rattle-version
rattle-wasm build --library > build.json
jq -e --arg rev "$revision" '.revision == $rev and .proof == "unchecked"' build.json > /dev/null
module="$PWD/.rattle-wasm/program.wasm"
printf '%s  %s\n' "$(jq -er .module build.json)" "$module" | sha256sum --check --status
node main.mjs "$module"
