# Check a deposit limit

Account 7 holds 60 and has a limit of 100

If a customer deposits 50, should the application credit 40, credit 50 or leave the balance at 60?

## Who stores the balance?

Try 40 and 41 in the browser

Each call starts at 60 and displays the returned balance without saving it

The Rattle function asks the host for the limit and returns either the full sum or the original balance

The [local host](#source-and-checks) stores the result for the next call

## Read the code

```rattle
{{#include ../main.rt}}
```

Why check `balance > ceiling` first?

If the balance already exceeds the limit, the function returns before subtracting a larger unsigned value from a smaller one

## Run the example locally

{{#include ../setup.md}}

You also need Node.js 24, WABT with `wasm-objdump`, Bash, GNU coreutils and jq

Start in an empty directory and run the Bash blocks in order from that directory

The first block creates `credit`, checks the module digest and runs four deposits in sequence

```bash
(
{{#include ../release.env}}
{{#include ../cases/credit/run.sh}}
)
```

Expect four balances and exit code 0

```text
{{#include ../cases/credit/expected.txt}}
```

Account 7 starts at zero, accepts 60, declines 50 and accepts 40

The last call tries to credit account 8, whose limit is zero

## Change one input

Use the same module and start both calls at 60, as in the browser

```bash
(
{{#include ../cases/credit/boundary.sh}}
)
```

```text
{{#include ../cases/credit/boundary.txt}}
```

A deposit of 40 fills the account and a deposit of 41 leaves the balance at 60

## Check the certificate

The build reports `proof: unchecked` for general WASM translation

Run these optional checks one at a time and allow several minutes for each

```bash
(
{{#include ../release.env}}
{{#include ../cases/credit/proof.sh}}
)
```

`prove` and `verify` must agree on the module and `scope: credit`

The certificate covers this example under the following assumptions and leaves the general verdict unchanged

## Credit assumptions

{{#include ../assumptions.md}}

## Remove a host assumption

In a disposable copy of the tools, the [release test](#source-and-checks) removes the promise to store the returned balance exactly once while keeping the WASM bytes unchanged

Expect `TypeMismatch`, exit code 2 and no certificate

A timeout or a different error leaves the check inconclusive

## Check your answer

If the function returns 100 but the database still holds 60, where would you look first?

Check the host code that writes the returned balance

Next, [prove a deposit fits](first-proof.md) using natural numbers in AnTT

## Source and checks

{{#include ../source.md}}
