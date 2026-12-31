# Check a deposit limit

Run a Rattle function in WebAssembly and separate the value it returns from the balance the host stores.

> Account 7 holds 60 and has a limit of 100. A deposit either fits in full or leaves the balance unchanged. Try the two amounts on either side of the limit.

If a customer deposits 50, should the application credit 40, credit 50 or leave the balance at 60?

## Who stores the balance?

**Rattle** is the language of the function that makes the decision. Its compiled WebAssembly runs here in your browser. The surrounding JavaScript is the host. It supplies the account limit and decides what to do with the result.

**AnTT** is the language of the proof. In [Prove a deposit fits](first-proof.md) you’ll write down the conditions under which the sum stays inside the limit. Use the slider to compare the two branches.

Try 40 and 41. The browser starts each call at 60 and displays the returned balance without saving it. The [local host](#source-and-checks) stores the result for the next call.

## Read the code

```rattle
{{#include ../main.rt}}
```

Why check `balance > ceiling` first?

If the balance already exceeds the limit, the function returns before subtracting a larger unsigned value from a smaller one.

## Run the example locally

{{#include ../setup.md}}

You also need Node.js 24, WABT with `wasm-objdump`, Bash, GNU coreutils and jq.

Start in an empty directory and run the Bash blocks in order from that directory.

The first block creates `credit`, checks the module digest and runs four deposits in sequence.

```bash
(
{{#include ../release.env}}
{{#include ../cases/credit/run.sh}}
)
```

Expect four balances and exit code 0.

```text
{{#include ../cases/credit/expected.txt}}
```

Account 7 starts at zero, accepts 60, declines 50 and accepts 40.

The last call tries to credit account 8, whose limit is zero.

## Change one input

Use the same module and start both calls at 60, as in the browser.

```bash
(
{{#include ../cases/credit/boundary.sh}}
)
```

```text
{{#include ../cases/credit/boundary.txt}}
```

A deposit of 40 fills the account and a deposit of 41 leaves the balance at 60.

## Check the certificate

The build reports `proof: unchecked` for general WASM translation.

Run these optional checks one at a time and allow several minutes for each.

```bash
(
{{#include ../release.env}}
{{#include ../cases/credit/proof.sh}}
)
```

`prove` and `verify` must agree on the module and `scope: credit`.

The certificate covers this example under the following assumptions and leaves the general verdict unchanged.

## Credit assumptions

{{#include ../assumptions.md}}

## Remove a host assumption

In a disposable copy of the tools, the [release test](#source-and-checks) removes the promise to store the returned balance exactly once while keeping the WASM bytes unchanged.

Expect `TypeMismatch`, exit code 2 and no certificate.

A timeout or a different error leaves the check inconclusive.

## Source and checks

{{#include ../source.md}}

## Check yourself

If the function returns 100 but the database still holds 60, where would you look first?

> Check the host code that writes the returned balance. Try tracing the account ID and the value passed to the write. A returned value alone tells you nothing about whether that write happened.
