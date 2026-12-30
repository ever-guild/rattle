# Change only the disposable copy in this empty directory
set -euo pipefail
release="${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag"
test "$(cat "$release/wasm/REVISION")" = "$revision"
unset RATTLE_WASM_STAGE
cp -R "$release/wasm" ./changed
cp "$release"/wasm/examples/credit/{main.rt,ffi.json} .
terms=changed/support/tools/wasm/proofs/contracts.json
jq -e '.credit.assumptions[-1] == "The host commits the returned balance exactly once."' "$terms" > /dev/null
jq 'del(.credit.assumptions[-1])' "$terms" > changed.json
mv changed.json "$terms"
./changed/bin/rattle-wasm build --library > build.json
status=0
./changed/bin/rattle-wasm prove > prove.json 2> rejection.txt || status=$?
test "$status" = 2
grep -q 'TypeMismatch.*checked' rejection.txt
test ! -e .rattle-wasm/certificate.json
printf 'exit=%s, TypeMismatch, no certificate\n' "$status"
