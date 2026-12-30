# Prove a deposit fits

The [deposit example](credit.md) returns 100 when you add 40 to 60

What must hold for the sum to stay within the limit for every permitted deposit?

## Read the goal

{{#include ../setup.md}}

Start in an empty directory and run the Bash blocks in order

Leave `?bound` open so AnTT can show the goal

```bash
{{#include ../release.env}}
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
{{#include ../cases/first-proof/goal.sh}}
)
```

The checker exits with code 1 because the proof is incomplete

Look for `⊢ balance + amount ≤ limit` and read the two premises above it

| Premise | What it says |
|---|---|
| `valid` | The opening balance is at most the limit |
| `room` | The deposit fits in the remaining space |

## Close the goal

Replace `?bound` with `omega`, an arithmetic tactic that uses both premises

```bash
{{#include ../release.env}}
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
{{#include ../cases/first-proof/finish.sh}}
)
```

When AnTT accepts `fits` and exits with code 0, the script prints `fits accepted`

## Remove a premise

Would `room` alone be enough?

Keep the accepted proof in `src/Lib.antt` and remove `balance ≤ limit →` and its argument `valid` from a copy

```bash
{{#include ../release.env}}
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
{{#include ../cases/first-proof/weaken.sh}}
)
```

The checker exits with code 1 and reports `TacticRefused`

The script succeeds only if it finds the expected counterexample

Take a balance of 1, an amount of 0 and a limit of 0

Subtraction on natural numbers stops at zero, so `0 ≤ 0 - 1` holds while `1 + 0 ≤ 0` fails

## What the proof covers

For all natural numbers that satisfy `valid` and `room`, the new balance stays within the limit

The [Rattle implementation](credit.md) uses unsigned 64-bit integers and relies on the host to supply the limit and store the result

Check the integer operations and the two host obligations separately

{{#include ../goals.md}}
