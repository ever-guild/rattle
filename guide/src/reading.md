# Further reading

Choose a source for the next question you want to answer.

## When the checker refuses a program

Read the first diagnostic and keep the smallest file that reproduces it. The [goal guide](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer-goals.md) helps interpret what AnTT expects. Use the [syntax reference](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/surface-syntax.md) to check a binder or import.

For a failed proof, compare the [tactic examples](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer-tactics.md) with the actual goal. Try to identify which premise would let the tactic finish.

## When you want a harder exercise

Read [the cubical primer](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer-cubes.md) alongside its [worked source](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/antt/docs/primer/src/Cubes.antt). Pick a square, list its corners and compare your list with the terms at the endpoints. The [theory chapter](theory.md) explains how to connect these calculations with the underlying model.

## When you want to ship code

Start with the three references for the pinned release.

{{#include ../references.md}}

Trace one assumption through the [Rattle threat model](https://github.com/ever-guild/rattle/blob/{{#include ../revision.md}}/rattle/docs/THREAT_MODEL.md). Then check the [current record of soundness issues](https://github.com/ever-guild/rattle/blob/main/antt/docs/soundness-record.md) for limitations that could affect your claim. The record on the main branch can change independently of this edition.
