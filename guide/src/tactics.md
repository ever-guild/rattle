# Tactics as terms

Inspect the goal left by a rewrite and choose a tactic for arithmetic, equalities or a combination of both.

> A tactic occupies the place of a proof in an expression. In `rw same omega`, the equality called `same` changes the goal and `omega` supplies evidence for the new goal.

## A deposit with two balance readings

A service reports a balance of `old` and a second reading of `new`. You have evidence that the two readings agree. The second reading leaves room for 20. Does the first reading leave room for 15?

Read the signature of `within` below. The first arrow after the three numbers asks for equality of the readings. The next premise states the budget. The last part is the result we need.

Use this complete file in the [practice project](install.md) and run `antt check --no-cache src`.

```antt
from Prim.Native.Nat use suc, zero, ℕ, ◌*◌, ◌+◌, ◌≤◌
from std.Path use ◌≡◌

within : (old new cap : ℕ) → old ≡ new → new + 20 ≤ cap → old + 15 ≤ cap
within old new cap same budget = rw same omega

consistent : (fee : ℕ → ℕ) (old new : ℕ) →
             old ≡ new → fee old ≡ fee new
consistent fee old new same = cc

after_fee : (fee : ℕ → ℕ) (old new : ℕ) →
            old ≡ new → fee new ≤ 5 → fee old + 15 ≤ 20
after_fee fee old new same cheap = grind

twice : (round : ℕ → ℕ) (x : ℕ) → round x ≡ x → round (round x) ≡ x
twice round x fixed = simp fixed

subtotal : ℕ → ℕ
subtotal zero = 0
subtotal (suc n) = subtotal n + 15

under_budget : (n : ℕ) → subtotal n ≤ n * 20
unfolding subtotal
under_budget zero = omega
under_budget (suc n) = omega (under_budget n)
```

## Pause after one rewrite

Replace `rw same omega` with `rw same ?rest`. Run `antt check --no-cache --goals src` and find the line beginning with `⊢`.

| Step | Goal |
|---|---|
| Start | `old + 15 ≤ cap` |
| Rewrite using `old ≡ new` | `new + 15 ≤ cap` |
| Use `budget` with `omega` | No remaining goal |

The second row is what the hole shows. The context above it still contains `budget : new + 20 ≤ cap`. Since 15 is at most 20, arithmetic suffices. Restore `omega` and check the file.

Try changing the requested 15 in `within` to 21. A counterexample you can construct by hand is `old = new = 0` with `cap = 20`. Both premises hold. The requested inequality fails. Restore 15 before continuing.

## Add an unknown fee function

For `consistent`, you know nothing about how a fee is calculated. But both readings go into the same function. The tactic `cc` uses congruence, the rule that applying a function to equal inputs gives equal outputs.

For `after_fee`, use that conclusion to replace `fee old` with `fee new`. The premise `cheap` bounds this fee by 5. Adding 15 gives at most 20. The tactic `grind` combines the equality and arithmetic in one search. Try replacing it with `rw same omega` to spell out the two steps.

## Apply one rule repeatedly

In `twice`, suppose rounding already leaves a value `x` unchanged. The premise `fixed` gives you the rule `round x ≡ x`. Applying it to the inner call leaves another call to round. The expression `simp fixed` uses the supplied rule repeatedly until it no longer matches.

Replace it with `rw fixed`. The checker reports `NoProofFound` because the first rewrite leaves `round x ≡ x`. Try `rw (fixed, fixed)` and check again. This time the two ends are identical.

## Give the tactic an induction hypothesis

A batch contains `n` items. Each costs 15, with a budget of 20 per item. The function `subtotal` adds 15 for each new item. The theorem `under_budget` follows exactly that recursion.

- At `zero`, nothing has been spent. The budget is zero too.
- At `suc n`, the total grows by 15 and the budget grows by 20. The recursive call `under_budget n` supplies the missing fact that the previous total already fit its budget.

Remove `(under_budget n)` from the last line. This time the refusal may suggest `n = 0` and `subtotal n = 6`. Check this example against the first clause of `subtotal`. It gives zero! The arithmetic tactic treated `subtotal n` as an independent number. Its example reveals a missing fact in the proof. Restore the recursive call and check again.

See the [tactic reference](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer-tactics.md) for what each tactic reads. The [next chapter](paths.md) looks inside the equality used by these proofs.

## Check yourself

If you remove the assumption that the readings agree, can the fee bound for the second reading alone justify adding 15 to the first fee and staying within 20?

> No. Let the fee function return its input. With `old = 6` and `new = 5`, the second fee meets the bound but the first fee plus 15 is 21.
