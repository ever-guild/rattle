# Symbols and commands

Copy a symbol into your editor or look up the command for your next check.

## AnTT symbols

Use the buttons to copy a character. You can also select it directly in the table.

| Symbol | How to read it | Example |
|---|---|---|
| `ℕ` | Natural numbers | `balance : ℕ` |
| `→` | A function, or a premise followed by its conclusion | `ℕ → ℕ` |
| `λ` | An anonymous function | `λ x. x` |
| `◌` | A slot in an operator name | `◌+◌` |
| `≤` | At most | `amount ≤ limit` |
| `⊢` | The goal after the context in a diagnostic | `⊢ balance + amount ≤ limit` |
| `≡` | A path between two endpoints | `x ≡ y` |
| `𝕀` | The interval | `i : 𝕀` |
| `↦` | A prescribed boundary value | `i = 0 ↦ x` |
| `∙` | Compose compatible paths | `p ∙ q` |
| `×` | A dependent pair | `(n : ℕ) × P n` |

The symbol alone does not import a definition. Check the `from … use …` lines in the [syntax chapter](syntax.md). Notice that the slot character in `◌+◌` is different from the number zero.

## Checker commands

Use the checker from [the practice project](install.md) in the project root. With that executable on your PATH as `antt`, these are the most useful commands.

| Command | When to use it |
|---|---|
| `antt check --no-cache --goals src` | Inspect the goal of a named hole and the available assumptions. |
| `antt check --no-cache src` | Check the complete project after filling the holes. |
| `antt type src/Lib.antt fits` | Read the type of the declaration named `fits`. |
| `antt nf src/Lib.antt NAME` | Inspect the normal form of a definition. Substitute the actual name. |

## Exit codes

For `antt check`, 0 signals acceptance, 1 means a refusal, 2 indicates a command error and 3 means the checker met a limit. Read the diagnostic before deciding whether a negative test passed.

The [credit certificate](credit.md) uses a separate driver with its own status codes.
