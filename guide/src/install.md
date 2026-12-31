# Install the tools

Set up the prebuilt checker and create a small project for the AnTT exercises.

> Use the release pinned by this guide for a new exercise. The WebAssembly archive includes AnTT and its libraries. You can check the examples without compiling the toolchain.

## Choose a machine

{{#include ../setup.md}}

Have Bash, Git, curl, jq, GNU tar, gzip, GNU coreutils, Node.js 24 and the GitHub CLI ready. Sign in with `gh auth login` if required. The local WASM lab also uses WABT, including `wasm-objdump`.

On another platform you can still [run the browser example](credit.md). For the terminal exercises use a compatible Linux machine.

## Select the release

Reuse your installation if it contains the matching `rattle-wasm-linux-x86_64.tar.gz`. Otherwise use the installer above with this tag. The installer verifies the release files and configures the selected tools under your prefix.

```bash
{{#include ../release.env}}
```

Keep the same Bash session for the remaining commands. If you installed elsewhere, export `RATTLE_PREFIX` with the absolute path to that installation first.

Put the bundled checker first on your PATH for this session. This lets you run `antt` directly in later chapters.

```bash
export PATH="${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag/wasm/support/antt/target/debug:$PATH"
```

## Prepare a practice directory

Use a fresh, empty directory. This step checks the revision before creating `src` and the project manifest. Run it once per practice directory.

```bash
(
{{#include ../cases/project.sh}}
)
```

The manifest maps `std` and `native` to the installed libraries. The `nat` extension lets the checker use the arithmetic tactics. Your own code goes in `src/Lib.antt`.

## Check a file

Save this entire example in `src/Lib.antt`. The signature says that given a natural number you can produce a natural number. The second line returns its argument.

```antt
from Prim.Native.Nat use ℕ

keep : ℕ → ℕ
keep n = n
```

Check the whole directory and look for the success message.

```bash
(
  set -euo pipefail
{{#include ../cases/first-proof/checker.sh}}
  "$checker" check --no-cache src
  echo 'Library accepted'
)
```

For the standalone AnTT examples later in the book, replace the contents of `src/Lib.antt` with one complete block and repeat the check. Keep any experiments you want to save in separate directories. The [first proof](first-proof.md) uses its own scripts, so start that chapter in another empty directory.

## Check yourself

The checker starts but cannot resolve a name from `std.Path`. Which two files would you inspect before changing the proof?

> Read the imports in `src/Lib.antt` and the `std` mount in `antt-project.json`. The import needs the right name and the mount must point at this release’s library.
