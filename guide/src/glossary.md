# Glossary

Connect the words in a checker diagnostic to a worked example.

## Programs and evidence

- **Contract.** The assumptions a caller must satisfy and the results an implementation promises. See [Contracts in Rattle](contracts.md).
- **Host.** The program around a compiled module. In [the deposit lab](credit.md) it tells the function the limit and receives its return value.
- **Invariant.** A property you want to preserve across steps. A balance within its limit is the invariant of the [first proof](first-proof.md).
- **Counterexample.** Specific inputs on which the assumptions hold but the conclusion fails. Removing the opening-balance premise exposes one.
- **Scope.** The exact claim a particular piece of evidence covers. A certificate with scope `credit` has different coverage from a theorem about the entire compiler.

## Proofs

- **Context.** The variables and facts available at a particular [goal](first-proof.md).
- **Hole.** A missing term such as `?bound`. Its expected type and context explain what you have to supply.
- **Tactic.** A way to construct a term at the current goal. See [Tactics as terms](tactics.md).
- **Unfolding.** Making a definition’s body available for computation in a proof. See [Opening a definition](unfolding.md).
- **Kernel.** The checker for elaborated terms. Its judgement depends on a [trusted base](trust.md).

## Cubes

- **Path.** A function of a dimension with prescribed endpoints. See [Equality as a path](paths.md).
- **Family.** A type that can depend on a parameter. [Transport](transport.md) moves an element as that type changes.
- **Proposition.** A type in which any two inhabitants are equal. A [set](propositions.md) has this property for its equality types.
- **Face.** A restriction such as `i = 0` on a [cube](faces.md). The values specified on different faces have to agree on their intersections.
- **Filler.** A higher-dimensional term that extends compatible data. Work through [a square](filling.md).
- **Higher inductive type.** A type whose constructors can specify paths as well as points. See [the worked example](hit.md).
- **Univalence.** The principle relating paths between types to equivalences between them. See [Univalence in action](univalence.md).
