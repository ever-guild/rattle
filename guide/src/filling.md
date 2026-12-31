# Fill a square

Use homogeneous composition to connect the ends of two paths that start at the same point.

> Give `hcom` a starting face and compatible sides. A fixed target gives the opposite face. A variable target gives the entire filling, including the sides you supplied.

## Work backwards from the missing edge

Suppose an original policy `x` has two equivalent implementations `y` and `z`. You already have `p : x ≡ y` and `q : x ≡ z`. You need a path `y ≡ z`.

You could go back along `p` and then forward along `q`. Here we will build a square that keeps both original paths visible. Move from bottom to top along `j` and from left to right along `i`.

| Part | Requirement |
| --- | --- |
| Bottom, `j = 0` | Stay at `x` |
| Left, `i = 0` | Follow `p` from `x` to `y` |
| Right, `i = 1` | Follow `q` from `x` to `z` |
| Top, `j = 1` | Connect `y` to `z` |

## Supply three sides

Put this in `src/Lib.antt` in the [practice project](install.md) and run `antt check --no-cache src`.

```antt
from std.Path use ◌≡◌

patch : {A : Type 0} {x y z : A}
    (p : x ≡ y) (q : x ≡ z) (i j : 𝕀) → A [
      | j = 0 ↦ x
      | i = 0 ↦ p j
      | i = 1 ↦ q j
    ]
patch {x = x} p q = λ i j.
    hcom 0 j x [ i = 0 ↦ k. p k | i = 1 ↦ k. q k ]

bridge : {A : Type 0} {x y z : A} → x ≡ y → x ≡ z → y ≡ z
bridge p q = λ i. patch p q i 1
```

The *cap* is the initial value `x`. Each *tube* describes motion on a side. For the left tube, `k. p k` starts at `p 0`, which is exactly `x`. The right tube passes the same check because `q 0` is also `x`.

## Calculate the three known faces

Two computation rules explain why the definition works.

1. When the destination `j` equals the start `0`, composition returns its cap.
2. On a specified side it returns the corresponding tube evaluated at `j`. For example, `patch p q 0 j` computes to `p j`.

The required path is the slice at `j = 1`. Its ends are `p 1` and `q 1`. There is no need to specify a formula for the interior of that edge.

Here every position has type `A`. For a varying family, `com` combines composition with [transport](transport.md). The [cubical primer](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer-cubes.md) shows the family binder.

## Select the wrong edge

Change `bridge` to return `λ i. patch p q i 0`. The checker reports `BoundaryMismatch` at `i = 0`. The chosen edge is the bottom, so both endpoints are `x`. Restore `1` to select the top.

## Check yourself

If we interchange the two tubes and update the side requirements accordingly, what type should the new top edge have?

> The left tube now ends at `z` and the right tube at `y`. Reading left to right gives `z ≡ y`.
