# Rattle guide

Build the [two lessons](src/SUMMARY.md) and the site from the repository root on Linux x86-64 with AVX2, Node.js 24, Bash, jq, curl, GNU tar, gzip and GNU coreutils

## Check a change

Choose an output directory that does not exist

```bash
bash .github/scripts/site.sh /tmp/rattle-site
```

[The site build](../.github/scripts/site.sh) calls [the Guide build](ci.sh) used by previews and Pages

It downloads mdBook, WABT and the [pinned Rattle WASM release](release.env) into a temporary directory and checks each SHA-256 digest

With mdBook 0.5.4, WABT and the pinned tools already installed, run [the local build](build.sh) instead

```bash
bash guide/build.sh /tmp/rattle-site
```

Open `guide/index.html` in the output directory and compare each lesson with its Markdown link

On a pull request, open **View deployment** for `docs-preview-<number>` when the [preview](../docs/ci/previews.md) is ready

For offline reading, download `rattle-preview-<number>` from [Documentation preview](../.github/workflows/preview.yml) and open `guide/index.html` in the extracted directory

The fast check [runs the examples](cases/), compares the balances, [checks all 80 deposits](test.mjs) and exercises the open goal, accepted proof and counterexample

## Check the certificate

Append `--full` to either command to run [`prove` and `verify`](cases/credit/proof.sh) and [remove a host assumption](cases/credit/reject.sh) in a disposable copy

On GitHub, open [Documentation](../.github/workflows/documentation.yml), choose **Run workflow** and enable `full` for the selected branch

Download `rattle-guide` from the successful run for offline reading

Allow several minutes for each step

The negative case must keep the same WASM bytes and fail with `TypeMismatch`, exit code 2 and no certificate

## Add a lesson

1. Add a chapter to [src](src/) and a matching link in [SUMMARY.md](src/SUMMARY.md) using a stable filename with lowercase letters, digits and hyphens
2. Include runnable blocks from [cases](cases/) with `{{#include}}` and check them against independently chosen results in [build.sh](build.sh)
3. Match both rendered versions to the checked blocks in [test.mjs](test.mjs)
4. Run `node guide/index.mjs --write` to refresh the lesson links in [llms.txt](../docs/llms.txt) and repeat the build

## Change the release

Update the [tag and revision](release.env) and the [archive digest](ci.sh) together, then run the full check before publishing

Keep the previous pin if any check fails

Leave generated pages, binaries and reports outside the source tree
