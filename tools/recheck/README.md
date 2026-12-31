# Recheck release proofs

The [release workflow](../../.github/workflows/release.yml) checks one commit. Use its compiler, its two AnTT kernels and the WASM archive built for that commit. Keep a separate output directory for each run

## Read a report

Start with `report.json`. A blocked run records the last step. Its output and error logs sit beside the report. The AnTT regression check also writes `progress.jsonl` before and after each command. A progress entry alone gives no verdict

- [Source](run.mjs) checks the TVM, WASM, contract and x86 statements in [claims.json](claims.json). The [TVM check](tvm.mjs) covers the [arithmetic rules](../../tvm-model/CLAIM.md), the exact inputs for `add42` and the listing, trace, moves and outcome of each of the 280 programs
- [Native](native.mjs) rechecks the generated Rattle proofs. The native library allows `Prim.Axiom.ac` and `Prim.Axiom.lem`. Each selected statement must report `axioms: none`
- [WASM](wasm.mjs) checks the installed examples. The `fare` group covers both fares. A certificate describes one program and its assumptions. General builds still report `proof: unchecked`
- [AnTT](gate.mjs) runs the regressions for [eight records](cases.mjs) and checks their status in the [soundness record](../../antt/docs/soundness-record.md). An open record or a missing case blocks publication

## Compare the two exports

Each proof gets two empty caches. Both kernels print the selected statements and their hashes. The reports must agree on each statement, its assumptions and the checked inputs

Count the modules in the cache root and `long/`. The kernels skip `records/`. The WASM comparison includes the declaration records when it compares the two exports

When a statement changes, read the old and new types and the dependency lists. Update the reviewed hash only after checking why it changed. Rerun both exports with the candidate tools

A change to the installed proof library can affect all ten [applications](applications.json). Rebuild each example from the archive, run `prove`, then use `verify --emit-antt` to review the generated files. Compare the receipt, source files, module count and dependencies even when the printed theorem stays the same

The release runs `order`, `declined` and `counter` on two runners each. Each runner starts without a cache, builds the example and checks one export. [Compare both exports](split.mjs) verifies the archive, tool versions, reviewed statements and both kernel reports from the same workflow attempt. A single pass cannot approve a release. If a pair is incomplete, rerun the full workflow

## Review a candidate

A maintainer approves one reference outside the release build. A new commit, archive, tool, statement or dependency needs a fresh review. Keep the approved reference with the decision

1. Download `reference.json` from `wasm-pairs-ATTEMPT` and the logs from the same attempt. The first run stops here if no reference has been approved
2. Check the revision, archive, installed files, tool versions and binary hashes against the intended release. Compare the native extensions and background assumptions for every profile. This workflow loads no plugins
3. Read the selected statements and check their dependencies. Each selected proof must report `axioms: none`, including proofs checked in a library that loads the two built-in axioms. A check with `--dev-axioms` cannot qualify
4. Record the decision separately. Only the maintainer may set `RATTLE_PROOF_BASELINE_SHA256` in the repository settings to the reviewed digest. The workflow never sets it. Rerun the whole workflow on the same revision and compare the regenerated reference before publication

For source and native proofs, use `source/` and `native/` in `release-proofs`. For an application, use `application-recheck-ATTEMPT-GROUP-PASS`. The two-runner groups use pass 1 and pass 2. Other groups use pass 0, with both exports in one job

For example, extract `entry-1-hash.out` from the entry job and read the dependencies of its receipt

```sh
node tools/recheck/dependencies.mjs --reference reference.json \
  --profile entry --root Application.receipt --log entry-1-hash.out
```

[The reader](dependencies.mjs) checks the log against the reference and prints the statement, its assumptions and the type and body hashes of the declarations it uses. Compare those rows with the reviewed definitions. The log retains the actual build receipt even where the portable example allows a new build

[The release check](approval.mjs) hashes the UTF-8 bytes of `JSON.stringify(reference.baseline)`. It covers the source and build inputs, compiler, native outputs, both proof manifests and the raw proof results. Each application also records its generated project, certificate, build report and exported modules. A candidate digest identifies what to review. Only the maintainer can approve it

## Run the checks

Use the repository root and the Node version from the verified archive. The workflow supplies the paths below

```sh
node --test tools/recheck/*.test.mjs
node tools/recheck/run.mjs --bin "$bin" --out "$out/source"
node tools/recheck/native.mjs --bin "$bin" --out "$out/native" \
  --build "$compiler" --bazel "$bazel"
node tools/recheck/wasm.mjs --bin "$bin" --out "$out/fare" \
  --dir "$wasm" --revision "$revision" --group fare
node tools/recheck/gate.mjs --out "$out/cases" --revision "$revision"
```

The example above runs the two fares. The release checks all nine groups

The first AnTT case builds the Rust test binary. Allow time for a cold build. CI gives the full step 330 minutes. For a local limit, run the last command under `timeout 330m` on Linux so the compiler and Cargo stop together
