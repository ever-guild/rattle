# Prove a deposit fits

Read an open goal, complete an arithmetic proof and find a counterexample by removing a premise.

> Start with a named hole. The checker shows the facts in scope and the result you need to supply. Replace the hole with `omega`, then test what happens when one fact disappears.

The [deposit example](credit.md) returns 100 when you add 40 to 60.

What must hold for the sum to stay within the limit for every permitted deposit?

## Read the goal

In the file below, `fits` names a statement. Read the arrows from left to right. For *any* three natural numbers, assume the balance is valid and the deposit fits in the remaining room. The last line of the signature is the claim you must prove. The definition gives names to those assumptions.

{{#include ../setup.md}}

Start in an empty directory and run the Bash blocks in order.

Leave `?bound` open so AnTT can show the goal.

```bash
{{#include ../release.env}}
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
{{#include ../cases/first-proof/goal.sh}}
)
```

The checker exits with code 1 because the proof is incomplete.

Look for `⊢ balance + amount ≤ limit` and read the two premises above it.

| Premise | What it says |
|---|---|
| `valid` | The opening balance is at most the limit |
| `room` | The deposit fits in the remaining space |

## Close the goal

Replace `?bound` with `omega`, an arithmetic tactic that uses both premises.

```bash
{{#include ../release.env}}
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
{{#include ../cases/first-proof/finish.sh}}
)
```

When AnTT accepts `fits` and exits with code 0, the script prints `fits accepted`.

## Remove a premise

Would `room` alone be enough?

Keep the accepted proof in `src/Lib.antt` and remove `balance ≤ limit →` and its argument `valid` from a copy.

```bash
{{#include ../release.env}}
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
{{#include ../cases/first-proof/weaken.sh}}
)
```

The checker exits with code 1 and reports `TacticRefused`.

The script succeeds only if it finds the expected counterexample.

Take a balance of 1, an amount of 0 and a limit of 0.

Subtraction on natural numbers stops at zero, so `0 ≤ 0 - 1` holds while `1 + 0 ≤ 0` fails.

## What the proof covers

For all natural numbers that satisfy `valid` and `room`, the new balance stays within the limit.

The [Rattle implementation](credit.md) uses unsigned 64-bit integers and relies on the host to supply the limit and store the result.

Check the integer operations and the two host obligations separately.

{{#include ../goals.md}}

## Check yourself

Could a function that always returns the old balance still pass this arithmetic proof?

> Yes. The theorem constrains a mathematical sum. It never calls the implementation. To rule out an ignored deposit, relate the returned value to the sum in the [accepting branch](credit.md#read-the-code). The [contracts chapter](contracts.md) works through a postcondition on another program.
