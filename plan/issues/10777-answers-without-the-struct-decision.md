---
id: 10777
title: "Prototype: the four answers without the struct decision, counted against the finished code"
status: in-progress
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/claude-slim-down
sprint: current
priority: high
horizon: l
feasibility: hard
reasoning_effort: max
task_type: analysis
area: compiler
goal: compiler-architecture
parent: 10773
related: [8948, 9513, 9637, 9782]
---

## Problem

First child of
[#10773](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10773-one-analysis-of-values),
which holds the decision, the measured starting point and the target
structure.

The object flow knows one form at 78 to 88 % of the places of Octane, the
"Are We Fast Yet" bundles and Acorn, and the finished code proves 15 to 70 %
(census of 2026-12-31 on main `50839c28ae`, table in the parent). The four
questions that the lowering asks (type of a value, layout of an object, form of
an access, targets of a call) are answered today only inside `factsWith` of
`src/ir/classes/sealed-facts.ts` and inside `sealedInvocations`, for instances
whose constructor became a struct.

The prototype states the same four answers for every place and every object,
from the flow alone, and shows three things before any consumer moves:

1. the answers cover at least the places that the finished code proves today;
2. they hold on real runs of the programs;
3. today's facts are these answers under today's decision, so that
   `sealed-facts.ts` can move onto them without a change in the emitted Wasm.

It also turns the scratch census into a tool, so that every later move of the
parent, and steps 1, 2 and 4 of the proposal in the other lanes, are measured
the same way.

## Implementation Plan

### Where it lives

Everything is outside the three budgeted layers until it carries, except one
seam:

| file | concern |
| --- | --- |
| `scripts/value-census.mts` | command line: programs and front door in, table or JSON out |
| `scripts/lib/value-census/compile.mts` | one compile through a named front door (Octane harness entry, command line build, Acorn of the speed guard, a file), with the finished IR and the analysis of that same compile |
| `scripts/lib/value-census/code-proofs.mts` | what the finished code does at each place |
| `scripts/lib/value-census/answers.mts` | the prototype: `typeOf`, `layoutOf`, `accessAt`, `targetsOf` |
| `scripts/lib/value-census/place-answers.mts` | which question each typed operation asks, and whether the answer is one form, with the reason where it is not |
| `scripts/lib/value-census/claims.mts` | the run-time check: the program runs in `node:vm`, every answer is compared with the value at its place |
| `scripts/lib/value-census/table.mts` | rows to the table and to JSON |
| `src/ir/classes/sealed-program.ts` | `watchProgramObjects`: hands the analysis of a compile (the known types, the vector test, the facts also where the program is not worth structs) to a listener |
| `tests/issue-10777-value-census.test.ts` | the criteria below on small programs |

The answers move into `src/ir/analysis/object-flow/` in the next child, in the
change that makes `sealed-facts.ts` ask them and deletes its closures.

### What it reuses, and what it must not copy

- The places: `typedOperations` and `keyOfOperation`
  (`src/compiler/typed-operations.ts`).
- The reading of the finished IR: `provenOperations`
  (`src/ir/text/type-proofs.ts`). The census passes it the program's own
  derived bodies as functions of the program (`isLiftedBodyRole`,
  `isVersionRole`) and the IR without arms that only throw or fill a cache.
  It has no walk over instructions of its own. When the report counts these
  two cases itself, the census drops both adjustments.
- The finished IR of a real compile: `subscribePreparedIrProgram`.
- Layouts and arrays: `sealedLayouts`, `provenArrays`
  (`src/ir/analysis/object-flow/`). The answers add no second description of a
  layout.
- What an instance inherits: `inheritedValue`, `keepsInherited`
  (`sealed-constructors.ts`), `accessorsAbove`.
- The run-time check: the instrumenting of `tests/helpers/sealed-claims.ts`
  (`insert`, marks). What is shared moves into a helper that both use.

### The answers

- `typeOf(expression)`: the flow's `Known`, unchanged.
- `layoutOf(object)`: the fields of an instance or a literal
  (`sealedLayouts`), and for an object that exists once (a function at top
  level with static members, a prototype, a namespace literal, a built-in such
  as `Math`) each property with the one value or the one home it has; or the
  reason for none.
- `accessAt(access)`: for the receivers that the flow gives, a field at one
  place of every layout, a value that every receiver inherits unchanged, an
  accessor with one body, an element of an array of one kind, a member of a
  text or number; or the reason for none. Whether the receivers are structs is
  no input.
- `targetsOf(call)`: the functions that the callee can be, with whether it can
  also be missing. One target and a few targets both count as one form, as the
  finished code proves both today.

Nothing in the answers tests how a class or a function is spelled, whether
code runs once, or what a bundler is called.

### Steps

1. The seam, the three front doors and the code proofs: the tool reproduces
   the scratch census (same counts on the nine Octane programs).
2. The answers, with objects that exist once and calls with several targets,
   which the scratch census did not cover.
3. The run-time check on Octane and the bundles.
4. The comparison with today's facts.
5. Compile time: the share of the object flow and of `sealedFacts` in each
   compile, which the parent needs for its choice between the two designs.

### Acceptance criteria

1. **Count.** On each of the nine Octane programs, the eight bundles in every
   spelling, and Acorn: the places where the answers give one form are at
   least as many as the places the finished code proves, and each place that
   the finished code proves and the answers do not is listed with its reason.
   Target: none on the bundles, under 1 % on Octane and Acorn.
2. **Spelling.** For each "Are We Fast Yet" program, the same source place
   gets the same answer in the bundle as shipped and in its rewritten forms
   (class declarations instead of expressions, without the `__commonJS`
   wrapper, the own `Set` renamed). Differences are listed and explained.
3. **Sound.** The run-time check reports no wrong answer on any Octane program
   or bundle, and a test shows that it does report a wrong one (an answer
   changed by hand).
4. **Today's facts fall out.** For each program, the accesses, calls and
   constructions of today's `SealedFacts` equal the answers restricted to the
   instances of today's sealed constructors. Differences are listed; each is
   either a fault of the prototype, which is fixed, or a place where today's
   facts know less, which is named.
5. **Code quality.** One concern per module as in the table, no module over
   250 code lines, no walk over IR instructions in the census, no second
   description of a layout, no test for a spelling. The seam is the only
   change under `src/`; the code lines it adds to the middle layer are offset
   in the file it touches, or granted in this file with the reason.
6. **Cost.** The share of the flow and of the facts in the compile time of
   each program is in the result, with date and head.

## Result

Open.
