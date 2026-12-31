#!/usr/bin/env bash
# Check the actual TypeScript graph and the proof, fixture and checker paths
# that the driver opens outside it. Run from the repository root.
set -euo pipefail
inputs=$(mktemp)
trap 'rm -f "$inputs"' EXIT
(
    cd tools/tvm
    node_modules/.bin/tsc --listFilesOnly
) > "$inputs"
{
    git ls-files --format="$PWD/%(path)" -- tools/tvm tvm-model spec/tvm.spec.md spec/k.spec.md
    git ls-files --format="$PWD/%(path)" -- .github/scripts/tolk-tools.sh \
        tools/tolk/research/evaa/{Acton.toml,LICENSE.md,contracts,tests/books.tolk} \
        tools/tolk/research/evaa/reference/{check.sh,getters.tolk.in,positions.tolk.in,package.json,package-lock.json}
} >> "$inputs"
for file in tools/tvm/lib/acceptance.ts tools/tvm/lib/getter/qualification.ts \
    tvm-model/consumer/src/P09.antt tvm-model/consumer/src/Getters.antt \
    tvm-model/antt/src/Observation.antt tvm-model/antt/src/GetterStep.antt \
    tvm-model/schemas/acceptance.schema.json tvm-model/schemas/getter-acceptance.schema.json \
    tvm-model/profiles/oracle60-v1.json tvm-model/sources.lock.json \
    tvm-model/reference/lean/Getters.lean tvm-model/fixtures/cp0-getter-v1/func-user.boc \
    tools/tolk/research/evaa/Acton.toml tools/tolk/research/evaa/LICENSE.md \
    tools/tolk/research/evaa/contracts/user.tolk \
    tools/tolk/research/evaa/contracts/logic/user-get-methods.tolk \
    tools/tolk/research/evaa/tests/books.tolk \
    tools/tolk/research/evaa/reference/check.sh \
    tools/tolk/research/evaa/reference/getters.tolk.in \
    tools/tolk/research/evaa/reference/positions.tolk.in \
    tools/tolk/research/evaa/reference/package.json \
    tools/tolk/research/evaa/reference/package-lock.json \
    .github/scripts/tolk-tools.sh; do
    grep -Fxq "$PWD/$file" "$inputs"
done
printf '%s\n' "$PWD/antt/Cargo.lock" "$PWD/antt/crates/antt-core/src/main.rs" >> "$inputs"
ci=(cargo run -q --locked --offline --manifest-path tools/ci/Cargo.toml -- tvm-inputs)
"${ci[@]}" < "$inputs"
if printf '%s\n' "$PWD/tools/tolk/tests/driver.test.ts" | "${ci[@]}" 2>"$inputs"; then
    echo 'Unexpected TVM dependency on a Tolk-only test' >&2
    exit 1
fi
grep -Fq 'missing TVM dependency: tools/tolk/tests/driver.test.ts' "$inputs"
