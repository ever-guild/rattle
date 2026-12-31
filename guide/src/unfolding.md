# Opening a definition

Decide when a proof needs to compute a function and give it access to just that definition.

> AnTT usually treats a call as opaque while checking another declaration. Two identical calls already agree. To compare a call with a number, you may need to open its definition.

## Compare three claims

An account with a limit of 100 and a balance of 60 has room for 40. When the balance reaches 100 the room drops to zero. A third claim says that calculating the room twice for the same balance gives identical results.

All three proofs use `refl`, the proof that a value equals itself. Only two need access to the subtraction. Can you spot which two before running the file?

Put this example in `src/Lib.antt` in the [practice project](install.md) and run `antt check --no-cache src`.

```antt
from Prim.Native.Nat use ℕ, ◌-◌
from std.Path use refl, ◌≡◌

room : ℕ → ℕ → ℕ
room limit balance = limit - balance

available : room 100 60 ≡ 40
unfolding room
available = refl

exhausted : room 100 100 ≡ 0
exhausted = unfold room in refl

twice_same : (b : ℕ) → room 100 b ≡ room 100 b
twice_same b = refl
```

## Trace the comparison

In `available`, the left side starts out as `room 100 60`. The line `unfolding room` allows the checker to replace this call with `100 - 60` while checking the proof body. The subtraction computes to 40. Both ends of the equality now agree, so `refl` works.

In `exhausted`, the expression `unfold room in refl` gives the same permission to a single term. The two sides reduce to zero.

In `twice_same`, the balance `b` is unknown. The two sides already contain the very same call. The proof works even if we change the formula for the remaining room.

## Diagnose a refusal

Delete just the line `unfolding room` and check again. The diagnostic for `available` shows the mismatch.

| What the checker needs | What reflexivity gives here |
|---|---|
| `room 100 60 ≡ 40` | `room 100 60 ≡ room 100 60` |

AnTT suggests adding the missing line. Try a different repair. Write `available = unfold room in refl` and run the check again.

## Choose a scope

- Use `unfold f in e` when only the expression `e` needs to see inside `f`.
- Use `unfolding f` just below a signature when several clauses of that declaration need it. Its scope covers the body. The signature is checked separately.
- A simple `abbrev` can compute wherever it is used. Reserve that for definitions you expect callers to compute with routinely.
- For a function in another module, look for a published lemma about its result. An author can also use `unfoldable pub` to let clients open the definition explicitly.

The [rules for modules and unfolding](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer-language.md) explain how these permissions interact.

## Check yourself

Change the definition to `room limit balance = balance - limit`. Which of the three proofs fails?

> Only `available` fails. The reversed subtraction gives zero for the first example. Subtracting equal numbers still gives zero, and the two calls in `twice_same` are still identical.
