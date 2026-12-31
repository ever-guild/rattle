# Dimensions and faces

Combine two independent equalities into a square and read a path between pairs along its diagonal.

> One dimension gives a line, two give a square. A face fixes a coordinate or equates two coordinates. A boundary tells AnTT what a term must compute to on each specified face.

## Separate two changes

A record contains a policy and a limit. You have a proof that two descriptions of the policy agree and a second proof that two expressions for the limit agree. How do you show that the corresponding pairs agree?

Call the policy path `p : x ≡ y` and the limit path `q : u ≡ v`. Let `i` control the policy and `j` control the limit. The term `(p i, q j)` lets the two vary independently. Its corners are easy to calculate.

| | `i = 0` | `i = 1` |
| --- | --- | --- |
| `j = 0` | `(x, u)` | `(y, u)` |
| `j = 1` | `(x, v)` | `(y, v)` |

## State what each edge must do

Use this as `src/Lib.antt` in the [practice project](install.md) and run `antt check --no-cache src`.

```antt
from std.Path use ◌≡◌

grid : {A B : Type 0} {x y : A} {u v : B}
    (p : x ≡ y) (q : u ≡ v) (i j : 𝕀) → (A × B) [
      | i = 0 ↦ (x, q j)
      | i = 1 ↦ (y, q j)
      | j = 0 ↦ (p i, u)
      | j = 1 ↦ (p i, v)
    ]
grid p q = λ i j. (p i, q j)

across : {A B : Type 0} {x y : A} {u v : B}
    → x ≡ y → u ≡ v → ◌≡◌ {A = A × B} (x, u) (y, v)
across p q = λ k. grid p q k k
```

The brackets in the type of `grid` turn it into an **extension type**. Each line in the brackets gives a face condition and the required value there. At `i = 0` the entire edge is `(x, q j)`. At `j = 1` it is `(p i, v)`. Their common corner has to agree from both directions. Substitute `i = 0` and `j = 1` to see both terms reduce to `(x, v)`.

## Take a diagonal

In `across`, `◌≡◌` spells out the equality operator so we can supply the type `A × B` explicitly. Otherwise the checker would have to infer the pair's type before checking its fields.

The expression `grid p q k k` uses the same dimension twice. At `k = 0` we get the first pair and at `k = 1` the last pair. Reusing the variable this way is a feature of Cartesian cubical type theory. You can also state `i = j` directly as a face condition.

## Trace a different line

Change `grid p q k k` to `grid p q k 0`. Predict its destination before running the checker. The second component now stays at `u`. The checker reports `BoundaryMismatch` at `k = 1` because it sees `(y, u)` where it needs `(y, v)`. Restore the diagonal.

## Check yourself

Which path do you get from `λ k. grid p q 1 k`?

> The first coordinate stays fixed at `y` and the second follows `q`. The endpoints are `(y, u)` and `(y, v)`.
