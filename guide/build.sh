#!/usr/bin/env bash
set -euo pipefail
source guide/release.env
site=${1:?Pass a new directory for the site}
if (( $# > 2 )) || [[ $# == 2 && $2 != --full ]]; then
    echo 'Usage: bash guide/build.sh NEW_DIRECTORY [--full]' >&2
    exit 2
fi
test ! -e "$site"
test "$(mdbook --version)" = "mdbook v0.5.4"
export RATTLE_PREFIX
RATTLE_PREFIX=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}")
wasm="$RATTLE_PREFIX/share/rattle/$tag/wasm"
test "$(cat "$wasm/REVISION")" = "$revision"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cases="$PWD/guide/cases"

# Run the checked scripts directly and compare them with the rendered examples
node guide/index.mjs
(
    cd "$work"
    bash "$cases/credit/run.sh" > balances
    diff -u "$cases/credit/expected.txt" balances
    bash "$cases/credit/boundary.sh" > boundary
    diff -u "$cases/credit/boundary.txt" boundary
    if [[ ${2:-} == --full ]]; then
        bash "$cases/credit/proof.sh"
        mkdir negative
        (cd negative && bash "$cases/credit/reject.sh")
        cmp credit/.rattle-wasm/program.wasm negative/.rattle-wasm/program.wasm
    fi

    cd "$cases/first-proof"
    mkdir "$work/first-proof"
    cat checker.sh goal.sh finish.sh weaken.sh > "$work/steps.sh"
    cd "$work/first-proof"
    bash -eu -o pipefail ../steps.sh
)
cp -R guide "$work/guide"
cp "$work/credit/main.rt" "$work/guide/"
jq -er '.credit.assumptions[] | "- " + rtrimstr(".")' "$wasm/support/tools/wasm/proofs/contracts.json" > "$work/guide/assumptions.md"
cp -R docs "$work/site"
node guide/build.mjs "$work"
node guide/test.mjs "$work"
mkdir -p "$(dirname "$site")"
mv "$work/site" "$site"
