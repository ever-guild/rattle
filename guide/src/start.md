# How to use this book

Choose a route through the guide and learn to tell an observation from a proof.

> A test starts with specific inputs. A proof starts with assumptions. Keep both in your notes and check whether your assumptions match the program you actually ran.

## Start with one question

An account holds 60. Its limit is 100. You ask to deposit 41. Which balance should appear on screen?

A developer could reasonably return 100 by accepting as much as fits. Another could return 60 by declining the whole deposit. Both answers respect the limit. **“Never exceed the limit” leaves the choice open.**

Write down which behaviour you want. In [Check a deposit limit](credit.md), try your prediction against a real WebAssembly function. Find the line in Rattle that makes the choice. If your prediction differs from the result, decide whether to change the requirement or the implementation.

## Follow one of three routes

- **Build something.** Try [credit](credit.md), [install the tools](install.md) and [prove the bound](first-proof.md). Then trace the connection between [contracts and code](contracts.md).
- **Learn the language of proofs.** Start with [syntax](syntax.md) and [data](data.md). Keep [symbols and commands](symbols.md) open in a second tab. Once you can read a signature, try the [path](paths.md) exercises.
- **Review a claim.** Read [the kernel and its limits](trust.md). Take the certificate in the deposit example and list what the caller has to do. Compare that list with the actual host implementation.

## Keep a small lab notebook

Use one line for the input, one for your prediction and one for the evidence. For example, “60 plus 41, expect 60, browser returned 60.” Then try a different opening balance on paper. What if the balance is already 101?

The example starts fresh on every browser call. A real application would have to read and persist the balance. A statement about the returned number cannot tell you whether the database was updated.

## Read at your pace

Use **Search** or press `/` to look up a word anywhere in the book. The clock gives you a quiet time limit. **Aa** changes the font, contrast, spacing and focus mode. Arrow keys move between chapters when you are reading.

Mark a chapter complete when you can answer its last question. The published guide keeps progress in this browser when local storage is available. The isolated pull request preview resets it on navigation.

## Check yourself

A function refuses every deposit and always returns the old balance. For an account that starts within its limit, does this satisfy the upper bound? Does it implement the intended deposit rule?

> Yes to the bound, no to the rule. Test a deposit that fits, such as 40 at a balance of 60. A complete contract also has to require the new balance to equal the sum in that case.
