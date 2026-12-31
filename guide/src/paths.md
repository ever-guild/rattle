# Equality as a path

Turn a proof about each input into an equality between two functions, then recover the proof at one input.

> A path `p : x ≡ y` has two fixed ends. AnTT checks `p 0` against `x` and `p 1` against `y`. To construct a path, give a term that meets both ends.

## Compare two policies

A policy receives a Boolean flag telling it whether a deposit fits. One version negates the flag twice. A simpler version keeps the flag unchanged. Will replacing the first with the second change the answer for any input?

For a known flag you can compute both results. For an unknown `b`, evaluation of `not b` has to wait. The library gives us `not-not b`, a proof that `not (not b) ≡ b`. Our task is to turn all those proofs into one path between functions.

## Read the two binders

Replace `src/Lib.antt` in the [practice project](install.md) with this file and run `antt check --no-cache src`.

```antt
from std.Bool use Bool, not, not-not
from std.Path use ◌≡◌

abbrev twice : Bool → Bool
twice b = not (not b)

abbrev keep : Bool → Bool
keep b = b

same_policy : twice ≡ keep
same_policy = λ i b. not-not b i

at_input : (b : Bool) → twice b ≡ keep b
at_input b = λ i. same_policy i b
```

Read `λ i b. not-not b i` from the outside in. The first argument `i` is a dimension in the interval `𝕀`. At each position we need a function, so the second argument `b` is its Boolean input.

| Position | Value at input `b` | Required function |
| --- | --- | --- |
| `i = 0` | `not (not b)` | `twice` |
| `i = 1` | `b` | `keep` |

This is **function extensionality**. Agreement at every input gives equality of the functions. The [path library](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/third_party/redtt/lib/src/Path.antt) packages the same exchange of arguments as `fun_ext`.

## Go back to one input

In `at_input` we already have `b`. We ask `same_policy` for the function at position `i` and apply it to `b`. The endpoints are now Boolean values. More generally, to apply a function `f` to both ends of a path `p`, write `λ i. f (p i)` or use the library term `ap f p`.

## Try a shorter proof

Replace the body of `same_policy` with `λ i b. b`. Check again. The first `BoundaryMismatch` names `i = 0`. AnTT needs the left endpoint to compute to `twice b`. Knowing that the two expressions agree requires the very proof we just removed. Restore the original body.

## Check yourself

If you evaluate `same_policy 1`, have you obtained a Boolean value?

> You get the function `keep`. Supply a Boolean argument as well, and `same_policy 1 b` computes to `b`.
