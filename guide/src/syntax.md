# Reading AnTT syntax

Read a function signature, supply an anonymous function and predict the result of applying it twice.

> Start at the colon to see what the caller supplies. Follow the arrows to the result. The line with the equals sign tells you how to compute it.

## Add twenty twice

An account holds 60. You want to preview two deposits of 20 each. The same operation runs twice, and the second call takes the result of the first. How would you describe that pattern once, so it also works for other operations?

Put this file in `src/Lib.antt` in the [practice project](install.md). Keep the [deposit proof](first-proof.md) in its own directory.

```antt
from Prim.Native.Nat use ℕ, ◌+◌

repeat_twice {ℓ} : {A : Type ℓ} → (A → A) → A → A
repeat_twice step start = step (step start)

preview : ℕ
preview = repeat_twice (λ balance. balance + 20) 60
```

Run `antt check --no-cache src`, then `antt nf src/Lib.antt preview` to evaluate the expression. You should see `100`.

## Read from the inside out

Read `λ balance. balance + 20` as “given a balance, return that balance plus twenty.” The dot separates the argument from the expression. The parentheses make the whole function one argument of `repeat_twice`.

| Expression | Value in this call |
|---|---|
| `start` | 60 |
| `step start` | 80 |
| `step (step start)` | 100 |

The [browser example](credit.md) starts each call with a fresh balance. This function explicitly feeds one result into the next. It also leaves out the limit check. Predict the result for two deposits of 21 before changing the file. Check and evaluate it again. The result is 102, which would exceed the original limit of 100. Restore 20 for the next steps.

## Read the type from left to right

Focus on `(A → A) → A → A`. The first argument is a function that accepts and returns values of the same type. The second argument is a starting value of that type. The result has that type too. This is what makes it possible to feed the output back in.

The braces in the signature play two roles.

- `{ℓ}` after the name introduces a universe level. The native natural numbers `ℕ` live in `Type 0`.
- `{A : Type ℓ}` introduces an implicit type argument. In `preview`, the result type `ℕ` tells AnTT which type to use.

Try spelling the call out as `repeat_twice {0} {A = ℕ} (λ balance. balance + 20) 60`. Both versions yield the same number.

## Break one token

The import spells addition `◌+◌`. Each dotted circle marks a place for an argument. At the call site those places are filled by `balance` and `20`, separated from the operator by spaces.

Remove both spaces in `balance + 20`. Check the file again. The `Scope` diagnostic mentions a single name, `balance+20`. Restore the spaces and run the check once more.

## Check yourself

If you change the body of `repeat_twice` to `step start`, will the signature still check? What will `preview` return with the original deposit of 20?

> Yes. One application also produces a value of type `A`. The result becomes 80. To require the particular result 100, add an equality to the specification.
