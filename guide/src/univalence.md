# Univalence in action

Distinguish two paths from the Boolean type to itself by transporting the same value along each one.

> Univalence relates equivalences between types to paths between types. A path can begin and end at the very same type and still change a value transported along it.

## Pick an observable difference

Two systems store the same decision. In one, `true` means “approved”. In the other, `true` means “blocked”. Passing a flag unchanged would reverse the meaning. Boolean negation converts between the two conventions.

Negation is its own inverse. The library uses the law `not-not` from [our first path](paths.md) to build the equivalence `not_equiv : Bool ≃ Bool`. The operation `ua` turns it into a path `Bool ≡ Bool`. There is another path with exactly the same endpoints, `refl`. How could we tell them apart?

## Send a flag along each path

Use this as `src/Lib.antt` in the [practice project](install.md) and run `antt check --no-cache src`.

```antt
from std.Bool use Bool, true, false, false≢true
from std.Bool.Negation use not_equiv
from std.Path use ap, refl, ◌≡◌
from std.Univalence use ua

abbrev observe : Bool ≡ Bool → Bool
observe p = coe 0 1 (i. p i) true

flipped : observe (ua not_equiv) ≡ false
flipped = refl

distinct : ua not_equiv ≡ refl → ⊥
distinct h = false≢true (ap observe h)
```

In `observe`, the argument `p` is a path **of types**. This makes `p i` a type at each position. The [transport operation](transport.md) starts with `true` in `p 0` and ends with a Boolean in `p 1`.

| Path | Operation on the flag | Result |
| --- | --- | --- |
| `refl` | Keep its value | `true` |
| `ua not_equiv` | Negate its value | `false` |

## Turn the experiment into a proof

Suppose `h` identified the two paths. Applying `observe` along `h` would identify the two results. But `false≢true` rules that out. This is the entire argument of `distinct`.

The Boolean values still form a [set](propositions.md). The two different paths here live one level higher, between types in a universe.

## Look inside the computation

In the [univalence implementation](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/third_party/redtt/lib/src/Univalence.antt), `ua e` is the line `λ i. V i A B e`. The V-type has `A` at one end and `B` at the other. Transport forward implements the function carried by `e`. For this closed Boolean example it computes far enough for `refl`. For a general equivalence use the library proof `ua-β`.

Try replacing `ua not_equiv` with `refl` in the signature of `flipped` only. The checker reports `TypeMismatch` because the result is now `true`. Change the expected flag to `true` and check again.

## Check yourself

Does `ua not_equiv` give a proof that `true ≡ false`?

> No. Its endpoints are both the type `Bool`. It transports a value between two encodings. The proof `distinct` uses the fact that the two Boolean values remain different.
