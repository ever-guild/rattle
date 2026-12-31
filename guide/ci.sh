#!/usr/bin/env bash
# Use the same pinned tools for PR review and Pages
set -euo pipefail
source guide/release.env
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export RATTLE_PREFIX="$work"
release="$work/share/rattle/$tag"
mkdir -p "$release"/{bin,wasm}
fetch() {
    curl -fsSL --retry 3 "$1" -o "$work/archive"
    echo "$2  $work/archive" | sha256sum --check
    tar -xzf "$work/archive" -C "$3"
}
fetch https://github.com/rust-lang/mdBook/releases/download/v0.5.4/mdbook-v0.5.4-x86_64-unknown-linux-gnu.tar.gz \
    3f28de05dafca9d0f2eab99c662116b0e37b89b1d96a08f8f430b9eeae958cd7 "$work"
fetch https://github.com/WebAssembly/wabt/releases/download/1.0.42/wabt-1.0.42-linux-x64.tar.gz \
    84895407a6bbb80e918f33b16b2fb2206021c150b6bc9ff6f761263a745ab131 "$work"
fetch "https://github.com/ever-guild/rattle/releases/download/$tag/rattle-wasm-linux-x86_64.tar.gz" \
    d0d78b752e303549c5e2ba17381fdb348b33e4f2ae90dc419a5ff75736dfc11c "$release/wasm"
ln -s ../wasm/bin/rattle-wasm "$release/bin/rattle-wasm"
export PATH="$work:$work/wabt-1.0.42/bin:$PATH"
bash guide/build.sh "$@"
