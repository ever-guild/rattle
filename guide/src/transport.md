# Transport along a path

Move evidence between related types and use that operation to show why two gate states must be distinct.

> A path lets you substitute equals. If `p : a ≡ b` and a ticket has type `Pass a`, transport along `p` gives a ticket of type `Pass b`.

## Make the evidence depend on the state

A gate can be unlocked or locked. Give an unlocked gate the type `Unit` of passes. Its single constructor is `tt`. Give a locked gate the empty type `⊥` of passes. This assignment of a type to each state is a **type family**.

Suppose someone gives you a path from unlocked to locked. Can you use it to create a pass for a locked gate? The attempt gives us a proof that such a path is impossible.

## Follow the type through the interval

Use this as `src/Lib.antt` in the [practice project](install.md). Run `antt check --no-cache src`.

```antt
from std.Path use refl, ◌≡◌

data Gate : Type 0 where
  unlocked : Gate
  locked : Gate

abbrev Pass : Gate → Type 0
Pass unlocked = Unit
Pass locked = ⊥

carry : {a b : Gate} → a ≡ b → Pass a → Pass b
carry p ticket = coe 0 1 (i. Pass (p i)) ticket

separate : unlocked ≡ locked → ⊥
separate p = carry p tt

reverse : {a b : Gate} → a ≡ b → b ≡ a
reverse {a = a} p = coe 0 1 (i. p i ≡ a) refl
```

In `carry`, `coe` takes a start, a destination, a family with bound variable `i` and the evidence to move. The family `Pass (p i)` begins at `Pass a` and ends at `Pass b`. The standard library calls this specialization `subst Pass p ticket`.

For `separate`, fill in the states explicitly.

| Position | Gate state | Type of pass |
| --- | --- | --- |
| `0` | `unlocked` | `Unit` |
| `1` | `locked` | `⊥` |

The initial ticket `tt` exists. Reaching the destination would give an element of the empty type. So `separate` turns any proposed equality into a contradiction.

## Reverse a path without reversing a dimension

The last definition changes the family. Read `p i ≡ a` at each end. At `0` we need `a ≡ a`, for which the constant path `refl` works. At `1` we obtain `b ≡ a`.

The library offers `sym p` for reversing a path and `p ∙ q` for following one path with another. Both use `hcom` to complete a diagram inside a fixed type. We will [build a missing edge](filling.md) with it. Here `coe` handles a type that can vary along the way.

## Try the wrong direction

In `carry` alone, swap `coe 0 1` for `coe 1 0`. Check again. The new start expects `Pass b` but `ticket` has type `Pass a`. To move backwards, reverse both the input and result types of `carry` as well. Restore the forward version for `separate`.

## Check yourself

Why does `reverse` start with `refl` even when the path `p` has different names at its endpoints?

> Only the starting type must accept the seed. At position `0`, the family `p i ≡ a` reduces to `a ≡ a`. Transport carries that seed to the desired `b ≡ a`.
