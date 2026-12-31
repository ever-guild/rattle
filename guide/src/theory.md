# Cartesian cubical theory

Derive a path along the diagonal of a square and predict which changes preserve its endpoints.

> In AnTT you can use the same dimension twice. Applying a square to `k` and `k` traces its diagonal. The boundary of the square determines where that path starts and ends.

## What makes the cube Cartesian?

Think of a square `s i j` as a term with two independent dimensions. To describe a line through it, substitute an endpoint or a variable for each dimension. You can reuse a variable, drop one or exchange the two.

| Expression | What it describes |
|---|---|
| `λ k. s 0 k` | The left edge |
| `λ k. s k 1` | The top edge |
| `λ k. s k k` | The diagonal from bottom left to top right |
| `λ i j. s j i` | The square with axes exchanged |

These substitutions explain the word **Cartesian**. There is no dimension expression `1 - k` for reflection. To reverse a path, use a construction such as `sym` from [the path library](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/third_party/redtt/lib/src/Path.antt#L31-L32).

A face condition, or **cofibration**, says where a rule applies. You can combine conditions with `∧` and `∨`. The condition `i = j` picks out the diagonal. Applying `s k k` actually restricts the term to it.

## Read the corners first

Suppose the left edge follows `p` from `a` to `b`, and the top follows `q` from `b` to `c`. Both rules apply at `s 0 1`. Here `p 1` and `q 0` both compute to `b`, so the edges agree.

Replace `src/Lib.antt` in the [practice project](install.md) with the following definitions.

```antt
from std.Path use ◌≡◌

diagonal : {A : Type 0} {a b c : A} →
           (p : a ≡ b) (q : b ≡ c) →
           ((i j : 𝕀) → A [ i = 0 ↦ p j | j = 1 ↦ q i ]) →
           a ≡ c
diagonal p q s = λ k. s k k

join : {A : Type 0} {a b c : A} →
       (p : a ≡ b) (q : b ≡ c) → a ≡ c
join {a = a} p q =
  diagonal p q (λ i j. hcom 0 i (p j) [ j = 0 ↦ _. a | j = 1 ↦ t. q t ])
```

The first definition takes a square as an argument. At `k = 0` the left edge gives `s 0 0` equal to `p 0`, hence `a`. At `k = 1` the top gives `s 1 1` equal to `q 1`, hence `c`. AnTT checks these equalities by computation, even with an unknown square.

## Supply the missing square

In `join`, `hcom` moves horizontally from the left edge to column `i`. The bottom stays at `a` while the top follows `q`. Setting the target to a variable gives the whole filler. Now `diagonal` can use it.

There are two distinct rules at work. Substitution reads a diagonal from a square you already have. The Kan operation `hcom` constructs a filler from compatible pieces in a fixed type. Its companion `coe` carries a value along a changing type, including a path between types obtained by univalence.

## Change one coordinate

Run `antt check --no-cache src`. Replace only `s k k` with `s 0 k` and run the check again. Expect `BoundaryMismatch` at `k = 1`. The new path reaches `b` and the signature still asks for `c`.

Restore the original expression. For the precise rules, read [intervals and cofibrations](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/kernel/cubical.md) and sections 11–12 of [AnTT's theory](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/kernel/theory.md). The latter explains which results about Sterling's theory carry over and which questions remain open for AnTT.

## Check yourself

If you use `λ k. s k 1` instead, which endpoint fails first?

> At `k = 0` the term becomes `s 0 1`, the shared corner `b`. The diagonal must start at `a`. The other end still reaches `c`.
