# Contracts in Rattle

Trace a caller's obligation and a function's return guarantee from Rattle source to AnTT proof terms.

> A verified caller establishes `requires` before a call. The function can use that fact to prove its body safe and establish `ensures` on return. The clauses themselves add no runtime checks.

## Follow one call

Open the [macros example](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/rattle/tests/programs/macros/src/main.rt). Its `main` promises an exit status of 20. The last line calls `double_of_next(BASE - 1)`.

Start with the argument. Integer division gives `BASE` the value `255 / 25 = 10`, so the call passes 9. Read the two clauses of `double_of_next` as AnTT propositions.

| Clause | Who proves it? | At this call |
|---|---|---|
| `requires { value < 100 }` | The caller | `9 < 100` |
| `ensures { result ≡ 2 * value + 2 }` | The function on return | `result ≡ 20` |

That is enough to reason about the return value from `main`. You can leave the macro expansion to the proof of the callee.

The crate also sets `#![total]`. This adds obligations to avoid panics and terminate under the [execution assumptions](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/rattle/docs/THREAT_MODEL.md). A postcondition on its own only constrains a normal return.

## Open the proof record

Find `main-needs` in [proofs/Lib.antt](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/rattle/tests/programs/macros/proofs/Lib.antt). Rattle generates this record type from the program. Each field of the supplied record answers one obligation.

1. `overflow_sub-result` justifies subtracting 1 from `BASE`.
2. `double_of_next-requires` establishes the precondition.
3. `returns` derives the promised status from the call's postcondition.

Each answer takes `known`, the facts available at that point, and uses `omega`. The callee has its own record. Look for its two addition checks, one for `value + 1` and one for adding that intermediate value to itself.

Finally, [Guarantee.antt](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/rattle/tests/programs/macros/proofs/Guarantee.antt) compares the generated guarantee for `main` with an explicit statement. If someone deletes the status clause, this comparison catches the change even if the remaining goals get easier.

## Test the arithmetic in isolation

The code computes in `u8`. Its contract describes those values using natural numbers. With `value < 100`, the largest intermediate is 100 and the largest result is 200. Try the final bound separately in `src/Lib.antt` of the [practice project](install.md) with the `nat` extension enabled.

```antt
from Prim.Native.Nat use ℕ, ◌+◌, ◌*◌, ◌<◌, ◌≤◌

fitsByte : (value : ℕ) → value < 100 → 2 * value + 2 ≤ 255
fitsByte value bound = omega
```

Run `antt check --no-cache src`. In this small lemma alone, change `100` to `128`. Predict a counterexample before running it again. At 127 the mathematical expression reaches 256.

The actual function also contains `check!(value < 120)`, a runtime branch that can abort. The original precondition rules that branch out. The arithmetic exercise covers only the final bound.

## Inspect a contract in your own crate

Keep longer predicates in `specs/`, reference them from the clauses and put the answers in `proofs/`. The [language guide](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/rattle/docs/GUIDE.md) traces a named predicate through all three files.

Use the target's `.dev` command for feedback. For a verdict, build the native target with proofs enabled and review exclusions and axioms. Run its tests separately. The [WASM deposit](credit.md) has its own certificate scope and host assumptions.

## Check yourself

Can a verified caller pass 100 because the mathematical result, 202, fits in a byte?

> The caller must establish `100 < 100`, which is false. The arithmetic bound only answers one question about the body. The published contract defines the inputs the caller may use.
