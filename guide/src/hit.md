# Higher inductive types

Define two forms of approval that count as equal and check which observations respect that decision.

> A higher inductive type can introduce both values and paths. A function out of that type has to say what it does along each path and meet the specified endpoints.

## Choose which distinctions matter

A request can be approved manually, approved automatically, or denied. The payment rule only needs to know whether approval was granted. An audit log may need to know who approved it.

For the payment rule, build a type that identifies the two ways of granting approval. Keep the original audit information separately. Once you identify two values by a path, any function on that type must take them to equal results.

## Introduce a path constructor

Use this file as `src/Lib.antt` in the [practice project](install.md). Run `antt check --no-cache src`.

```antt
from std.Bool use Bool, true, false
from std.Path use ap, refl, ◌≡◌

data Decision : Type 0 where
  manual : Decision
  automatic : Decision
  denied : Decision
  agree : manual ≡ automatic

abbrev approved : Decision → Bool
approved manual = true
approved automatic = true
approved denied = false
approved (agree i) = true

same_answer : ap approved agree ≡ refl
same_answer = refl
```

The first three constructors give points of `Decision`. The fourth, `agree`, gives a path. Its values at `0` and `1` are fixed to `manual` and `automatic` respectively. This is the one-dimensional version of the [boundary conditions](faces.md) we gave to a square.

## Check the function on the path

Look at the clause `approved (agree i) = true`. Substitute each endpoint for `i` and compare it with the point clause that applies there.

| Input | Point clause | Path clause |
| --- | --- | --- |
| `agree 0` | `approved manual` gives `true` | `true` |
| `agree 1` | `approved automatic` gives `true` | `true` |

The final proof, `same_answer`, says a little more. Applying `approved` to the whole path gives the constant path at `true`. The definition uses `abbrev` so that AnTT can compute through the clauses when checking `refl`.

## Try to recover the approval method

Change only `approved automatic = true` to `approved automatic = false`. Check the file. The diagnostic names the path clause and the face `i = 1`. Even if you rewrote that clause, producing a Boolean path with those endpoints would require `true ≡ false`.

Restore the point clause. If you genuinely need to distinguish approval methods, keep them as separate constructors in an ordinary data type before mapping to `Decision`.

## Check yourself

Can you match a variable `p : x ≡ y` with the pattern `agree i` to inspect an arbitrary equality?

> No. The pattern in `approved` matches an input of type `Decision` built using its named path constructor. An arbitrary equality has no such constructor to inspect. Apply the path to a dimension instead.
