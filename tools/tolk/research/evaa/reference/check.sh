#!/usr/bin/env bash
# Compare the port with the upstream contracts in a fresh local emulator
set -euo pipefail
capture=
if [[ $# -gt 0 ]]; then
    if [[ $# -ne 2 || $1 != --capture ]]; then
        echo "Usage: $0 [--capture DIR]" >&2
        exit 2
    fi
    capture=$2
    [[ -n $capture ]] || { echo '--capture requires a directory' >&2; exit 2; }
    [[ $capture = /* ]] || capture="$PWD/$capture"
    if [[ -e $capture || -L $capture ]]; then
        echo "Capture directory already exists: $capture" >&2
        exit 2
    fi
fi
root=$(cd "$(dirname "$0")/.." && pwd)
rev=d9138cb24f03b53522774351aceb38c51a047eee
archive_sha=a4d15839ebb894456eaf9ead284b81c0032ffdd366d5d0ad1197cc2c96542980
check_acton() {
    local binary expected
    binary=$(command -v acton)
    expected=$(node - "$root/../../../../tvm-model/sources.lock.json" "$rev" "$archive_sha" <<'NODE'
const [, , path, revision, archiveSha256] = process.argv
const { evaa } = require(path)
if (evaa.repository !== 'evaafi/contracts' || evaa.revision !== revision || evaa.archiveSha256 !== archiveSha256 ||
    evaa.acton !== '1.2.1' || evaa.func !== '0.4.6' || evaa.tolk !== '1.5.0')
    throw new Error('Different EVAA build inputs')
console.log(evaa.actonSha256)
NODE
    )
    printf '%s  %s\n' "$expected" "$binary" | sha256sum --check
    [[ $(acton --version) == 'acton 1.2.1 '* ]] || { echo 'Expected Acton 1.2.1' >&2; exit 1; }
}
if [[ -n $capture ]]; then check_acton; fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ -n ${EVAA_ARCHIVE:-} ]]; then
    cp -- "$EVAA_ARCHIVE" "$work/upstream.tar.gz"
else
    curl --proto '=https' -fsSL --retry 3 "https://codeload.github.com/evaafi/contracts/tar.gz/$rev" -o "$work/upstream.tar.gz"
fi
cd "$work"
printf '%s  upstream.tar.gz\n' "$archive_sha" | sha256sum --check
tar -xzf upstream.tar.gz --strip-components=1 "contracts-$rev/contracts" "contracts-$rev/LICENSE.md"
cmp LICENSE.md "$root/LICENSE.md"
cp "$root/reference"/package*.json .
npm ci --ignore-scripts --no-audit --no-fund
mkdir -p port/{fixtures,tests}
for name in master user blank; do
    node_modules/.bin/func-js --require-version 0.4.6 --boc "port/fixtures/$name.boc" "contracts/$name.fc"
done
cp -R "$root"/{Acton.toml,contracts,LICENSE.md} port/
cp "$root/tests/books.tolk" port/tests/
cp "$root/reference/positions.tolk.in" port/tests/positions.test.tolk
if [[ -n $capture ]]; then
    cp "$root/reference/getters.tolk.in" port/tests/getters.test.tolk
fi
cd port
acton build --clear-cache
acton test --no-studio-reporting --fuzz-seed 42 --reporter junit --junit-path build/junit
passed='count(//testcase)=2 and not(//failure|//error|//skipped)'
if [[ -z $capture ]]; then
    test "$(xmllint --nonet --xpath "$passed" build/junit/*.xml)" = true
    echo 'Both implementations passed the position and rounding checks'
    exit 0
fi

check_acton
suites=(build/junit/*.xml)
test "${#suites[@]}" = 2
for suite in positions getters; do
    label=positions
    if [[ $suite == getters ]]; then label='getter capture'; fi
    names="count(//testcase[@name='test EVAA FunC $label'])=1 and count(//testcase[@name='test EVAA Tolk $label'])=1"
    test "$(xmllint --nonet --xpath "$passed and $names" "build/junit/TEST-$suite.test.tolk.xml")" = true
done

# Export the original compiler outputs. Re-encoding a mounted cell can reorder its DAG.
node <<'NODE'
const fs = require('node:fs')
for (const name of ['Master', 'User']) {
    const abi = JSON.parse(fs.readFileSync(`build/abi/${name}.json`, 'utf8'))
    if (abi.compiler_version !== '1.5.0') throw new Error(`Expected Tolk 1.5.0 for ${name}`)
    const encoded = JSON.parse(fs.readFileSync(`build/${name}.json`, 'utf8')).code_boc64
    const bytes = Buffer.from(encoded, 'base64')
    if (!bytes.length || bytes.toString('base64') !== encoded) throw new Error(`Invalid code BoC for ${name}`)
    fs.writeFileSync(`build/tolk-${name.toLowerCase()}.boc`, bytes, { flag: 'wx' })
}
NODE
mkdir -- "$capture"
for name in master user; do
    cp "fixtures/$name.boc" "$capture/func-$name.boc"
    cp "build/tolk-$name.boc" "$capture/"
done
cp build/{func,tolk}-inputs.boc "$capture/"
echo "EVAA getter captures written to $capture"
