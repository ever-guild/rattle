# Propositions and sets

Decide which parts of an approval record you can forget while keeping enough information to prove a claim.

> In a proposition any two inhabitants are equal. In a set any two proofs of the same equality are equal. A set can still contain distinct values.

## An answer and its evidence

Consider a flag `b : Bool` and a proof `p : b ≡ true`. Two flags can disagree. Two proofs that the *same* flag equals `true` cannot meaningfully disagree, because `Bool` is a set.

In AnTT these properties are themselves types. A term of type `IsProp A` takes any `x y : A` and produces `x ≡ y`. A term of type `IsSet A` takes `x y : A` and produces `IsProp (x ≡ y)`. Neither property supplies a first inhabitant of `A`.

## Forget the choice

**Propositional truncation** turns `A` into `∥ A ∥₁`. Given `a : A`, the term `∣ a ∣₁` records that a witness exists. Try the following as `src/Lib.antt` in the [practice project](install.md) with `antt check --no-cache src`.

```antt
from std.Bool use Bool, Bool-set, true, false
from std.Logic use ∥∥₁_prop, ∥∥₁_elim
from std.Path use ◌≡◌

same_proof : (b : Bool) (p q : b ≡ true) → p ≡ q
same_proof b p q = Bool-set b true p q

forgotten : ∣ true ∣₁ ≡ ∣ false ∣₁
forgotten = ∥∥₁_prop _ _

recover : (b : Bool) → ∥ b ≡ true ∥₁ → b ≡ true
recover b t = ∥∥₁_elim t (Bool-set b true) (λ p. p)
```

Read `Bool-set b true` as the proof that `b ≡ true` is a proposition. Applying it to `p` and `q` gives the path between them in `same_proof`.

In `forgotten` the two flags enter the truncation separately. The lemma `∥∥₁_prop` identifies the resulting witnesses. The two underscores ask AnTT to infer those witnesses from the goal.

## Decide what you can recover

Compare two possible fields in a receipt.

| Field type | What a reader learns |
| --- | --- |
| `∥ Bool ∥₁` | Someone can provide a flag. Either value works. |
| `∥ b ≡ true ∥₁` | Someone can prove that this particular flag is true. |

The second field is useful. In `recover`, `∥∥₁_elim` asks for a truncated witness, a proof that the target is a proposition, and a way to turn an ordinary witness into that target. Here the last step just returns the proof it received.

## Test the boundary

Change the signature of `forgotten` to `forgotten : true ≡ false`. Check again. The library proof only relates elements of a truncation. AnTT reports `TypeMismatch` because the required path now lives in `Bool`. Restore the truncation.

## Check yourself

Could a function recover the original flag from `∥ Bool ∥₁` for both possible inputs?

> No. Apply such a function to both ends of `forgotten` using the [action on paths](paths.md). If both flags were recovered faithfully, the result would be a path from `true` to `false`.
