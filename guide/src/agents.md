# Working with an agent

Give an agent a reproducible question and audit its answer against the checked files.

> State the behaviour you care about, the inputs that distinguish it and the evidence you expect back. Ask the agent to stop if it would need to change your claim.

## Ask for a prediction first

A vague request to “verify deposits” leaves room for an agent to prove a true but irrelevant property. Give it a case where two possible interpretations disagree. For a teaching session, paste this request into your agent.

```text
Use https://ever-guild.github.io/rattle/llms.txt
Teach me the deposit rule from the guide.
Start at 60 with a limit of 100. Ask me to predict deposits of 40 and 41
before you run either case. Reset the balance between calls.
Trace the branch taken in each case and show who saves the result.
```

In a pull request preview or offline, replace the URL with the local [agent index](../llms.txt) and attach the Markdown for the deposit and proof chapters from the same build.

An agent that runs both deposits in sequence might report 100 twice. It would have changed the second opening balance. Compare the transcript with the [browser lab](credit.md) before debugging the arithmetic.

## Narrow the claim

Now give the agent a proof task in an empty directory with the [pinned tools](install.md).

```text
Follow the first-proof chapter. Keep the signature of fits unchanged.
Show the open goal, check the completed proof without a cache, then remove
only the opening-balance premise in a copy. Report the first counterexample.
Include the release, commands, exit codes and paths to both files.
```

Review the accepted signature first. Make sure the conclusion is still a bound on the **sum**, and that nobody added the conclusion to the premises. Read the actual diagnostic in the final run. A missing file and a rejected proof can both interrupt a script.

## Review a report

| Agent report | What to ask for |
|---|---|
| “It passes.” | The exact command, project root, checker revision and exit code. |
| “I fixed the proof.” | A diff of the statement and its assumptions alongside the proof term. |
| “The WASM is verified.” | The module digest, scope, host obligations and general translation verdict. |
| “The deposit was saved.” | The host write and a second read of that same account. |

Try writing your own request for a deposit of zero. Decide which observation could tell an accepted zero deposit from a declined one. Does the public return value expose it?

## Check yourself

The agent returns a successful check after inserting `balance + amount ≤ limit` as a third premise. What did that check establish?

> The proof can return the very fact you asked it to derive. Restore the original signature and require a check using only the two original premises. Compare against the [worked proof](first-proof.md).
