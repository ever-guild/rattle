# Data and records

Build a batch of deposits, compute its total and attach proof that it fits the remaining allowance.

> Constructors describe the possible shapes of a batch. A record combines a particular batch, an allowance and evidence that the two agree.

## Choose a shape

Suppose the account has room for 40. Two deposits arrive, for 15 and 25. We want to issue one receipt for the batch. What would stop us from issuing the same receipt for 15 and 26?

Read just the first declaration after the import. A `Batch` is either `empty` or an amount followed by another batch. The names `empty` and `add` are constructors. Building `add 15 (add 25 empty)` packages the two amounts. The summation happens later.

Replace the contents of the [practice file](install.md) with this complete example.

```antt
from Prim.Native.Nat use ℕ, ◌+◌, ◌-◌, ◌≤◌

data Batch : Type 0 where
  empty : Batch
  add : ℕ → Batch → Batch

total : Batch → ℕ
total empty = 0
total (add amount rest) = amount + total rest

count : Batch → ℕ
count = elim [ empty ↦ 0 | add _ (rest → n) ↦ 1 + n ]

record Receipt : Type 0 where
  deposits : Batch
  limit : ℕ
  fits : total deposits ≤ limit

example : Receipt
unfolding total
example = record {
  deposits = add 15 (add 25 empty);
  limit = 40;
  fits = omega
}

summary : Receipt → ℕ × ℕ
summary r = (count r.deposits, r.limit - total r.deposits)

result : ℕ × ℕ
result = summary example
```

## Follow the recursive call

Run `antt check --no-cache src`. Before evaluating `result`, trace what happens to `total`.

| Batch | Expression after one step |
|---|---|
| `add 15 (add 25 empty)` | `15 + total (add 25 empty)` |
| `add 25 empty` | `25 + total empty` |
| `empty` | `0` |

Read back up the table. The inner sum is 25, so the outer sum is 40. In the second clause of `total`, the recursive call consumes `rest`, a smaller part of the matched batch. This is **structural recursion**. Replacing `rest` in that call with the original batch would lose the reason it terminates.

The `count` function uses the expression form `elim` for the same two cases. It ignores the amount with `_`. In `(rest → n)`, the name `n` stands for the count already computed for the smaller batch. Each `add` contributes one.

## Read the evidence on the receipt

The last field of `Receipt` depends on the first two. By the time AnTT reaches `fits = omega`, it knows which amounts and limit the proof must cover. The line `unfolding total` lets it compute the sum. The [next chapter](unfolding.md) explains when to add that line.

Run `antt nf src/Lib.antt result`. The pair `(2, 0)` gives the number of deposits and the unused allowance. A record has named fields like `r.limit`. A pair has numbered fields, so `result.0` is the count and `result.1` is the allowance left.

## Change one deposit

1. Replace 25 with 20, check the file and evaluate `result`. The pair becomes `(2, 5)`.
2. Replace 20 with 26. The checker reports `TacticRefused` at `fits`. The sum is now 41. The later error at `result` follows from the refused receipt.
3. Restore 25 and check again.

## Check yourself

Natural number subtraction stops at zero. Why would a remaining allowance of zero, by itself, be insufficient evidence that a batch fits?

> Spending 40 out of 40 and spending 41 out of 40 both leave zero after truncated subtraction. The `fits` field requires the original inequality and rules out the second batch.
