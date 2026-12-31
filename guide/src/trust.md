# The kernel and its limits

Read a successful AnTT report and identify the assumptions behind the verdict.

> A check can succeed with an empty cache and still report `clean: false`. Look at the theorem AnTT checked, the items it reused and the native code it called.

## What did the kernel see?

In [the deposit proof](first-proof.md) you supplied the word `omega`. The elaborator resolved names, filled implicit arguments and turned the tactic into a core term. The main kernel, `antt-judge`, checks that term against its type.

A mistake in the statement can survive this process. A theorem about natural numbers may be exactly right while saying nothing about the database write you intended to review.

Return to the directory containing the accepted `fits` proof. Stay outside the `weaker` copy. Use the [same prebuilt checker](install.md) for all three steps.

```bash
antt check --no-cache src &&
  antt print --no-cache --standalone src/Lib.antt fits
```

Read the exit status of the whole check before inspecting the printout. A query about one name can succeed even when a different declaration fails.

Find `demo.fits.@unfolding` in the output. Read its type before its body. Check that the opening balance is bounded, that the amount fits in the remaining room and that the conclusion bounds the sum. The standalone print includes dependencies and can be long.

## Read the trust report

With the project files unchanged, run `antt report --no-cache src`. Compare the following fields in the JSON with your prediction.

| Field | Expected for this proof | Meaning |
|---|---|---|
| `verdict` | `accepted` | The check succeeded |
| `trust.assumed` | `[]` | No assumed items reported |
| `trust.on_trust_by_module` | `[]` | No cached modules taken on trust |
| `trust.native_extensions` | `["nat"]` | Native arithmetic enabled |
| `trust.clean` | `false` | The trust report has more to disclose |

Find `trust.native_answers`. Look for the entry for `demo.fits.@unfolding`. Its operations include addition, subtraction and comparison. This distinguishes enabling an extension from actually using it in a check.

## Compare two runs

Make an empty cache for this exercise. Run the same check twice, changing nothing between runs.

```bash
(
  set -euo pipefail
  ANTT_CACHE_DIR=$(mktemp -d)
  export ANTT_CACHE_DIR
  antt check src
  antt check src
)
```

Compare the summaries. The second run can reuse earlier verdicts for whole modules or declaration groups. AnTT trusts those items without checking their types again. Keep the cache private and use `--no-cache` for a fresh review of frozen sources.

Record the release, `antt.kernel_build`, command, verdict and trust report together. If the check ends at a resource limit, the result is inconclusive.

## Where a second check helps

The separate [antt-core tool](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/core-checker.md) can recheck complete module artifacts with another kernel, without running the elaborator. It needs matching inputs and a compatible build. The WASM archive used here ships only the main checker.

The [second kernel's proof notes](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/kernel/proved.md) describe an unpublished proof about a translation of its rules. Its scope excludes the main kernel. Consult the [verdict guide](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/what-accepted-says.md) and [soundness record](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/soundness-record.md) when deciding what to rely on.

## Check yourself

A reviewer ran `antt check --no-cache src` and reported that `fits` proves the host stores the returned balance exactly once. Which part of the evidence would you challenge?

> Read the printed type of `fits`. It bounds a sum and mentions no write. The [credit example](credit.md) lists the host's write as an assumption. Rechecking the same arithmetic cannot establish that assumption.
