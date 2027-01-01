---
id: 10777
title: "Prototype: the four answers without the struct decision, counted against the finished code"
status: in-progress
created: 2026-12-31
updated: 2027-01-01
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

The prototype and the census are a tool under `scripts/`, outside the three
budgeted layers, until the answers carry. One concern per module:

| file | concern |
| --- | --- |
| `scripts/value-census.mts` | the command: programs in; the table, the checks, the spellings and JSON out; the status |
| `scripts/lib/value-census/front-door.mts`, `benchmark-door.mts` | one program through its own front door, in a process of its own: the compiler's command line for a file, the harness of the benchmarks for Acorn of the speed guard and for Octane |
| `…/hook.mts`, `asked.mts` | loaded into that process: the census of the program that the command compiled, written when the command ends; what the command and the hook say to each other |
| `…/observe.mts` | each compile as the census sees it: the analysis that it lowered with and the IR that it handed to its backend |
| `…/answers.mts` | the prototype: `typeOf`, `layoutOf`, `accessOf`, `targetsOf`, with `keysOf`, `instanceTest` and `whyNoForm` |
| `…/questions.mts` | which question each typed operation asks |
| `…/place-answers.mts` | whether the answer to a question is one form, and the reason where it is not |
| `…/places.mts`, `code-proofs.mts` | the places of a program's own files; what the finished code does at each, read by the report's own `provenOperations` |
| `…/census.mts` | one row for each place |
| `…/table.mts` | rows to sums, to the table and to the reasons behind its differences |
| `…/spellings.mts` | the census of one spelling of a program against another |
| `…/todays-facts.mts` | whether today's facts follow from the answers |
| `…/run-check.mts`, `run-source.mts`, `probes.mts`, `claims.mts`, `births.mts` | the check on a real run: the program as Node runs it, a probe at each value that an answer makes a claim of, what has to hold of it, and which object of the run stands for one of the analysis |
| `…/times.mts` | where a compile spends its time |
| `…/checks.mts` | what each check says of a program, and which of them fail the command |
| `tests/issue-10777-value-census.test.ts` | the criteria below on small programs, and the statuses of the command |

Under `src/`:

| file | change |
| --- | --- |
| `src/ir/classes/sealed-program.ts` | the seam `subscribeProgramObjects`: every compile that asks for the facts of its objects tells a listener the known types, the vector test and the facts (also where the program is not worth structs), or that it has none |
| `src/shared/subscribers.ts` | the list of listeners behind this seam and behind `subscribePreparedIrProgram`, which had its own |
| `src/ir/classes/sealed-instance-tests.ts` | `sealedInstanceTests` takes what counts as an object that a class test tells from the rest, so that the census asks it for every object with a form; two lazy values use `lazily` |
| `src/compiler/typed-operations.ts`, `src/ir/analysis/object-flow/functions.ts` | `EQUALITIES`, `LOGICAL` and `CALL_OR_APPLY` are exported instead of being spelled a second time in the tool |

The answers move into `src/ir/analysis/object-flow/` in the next child, in the
change that makes `sealed-facts.ts` ask them and deletes its closures.

### What it reuses, and what it must not copy

- The places: `typedOperations` and `keyOfOperation`
  (`src/compiler/typed-operations.ts`).
- The reading of the finished IR: `provenOperations`
  (`src/ir/text/type-proofs.ts`), with the functions of the program as the
  report takes them (`programFunctions`, since
  [#10784](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10784-report-derived-bodies)).
  The census has no walk over instructions and no reading of its own, and the
  command fails where its counts are not those of the compiler's report of the
  same compile.
- The finished IR of a real compile: `subscribePreparedIrProgram`.
- Layouts and arrays: `sealedLayouts`, `provenArrays`
  (`src/ir/analysis/object-flow/`). The answers add no second description of a
  layout.
- What an instance inherits: `inheritedValue`, `keepsInherited`
  (`sealed-constructors.ts`), `accessorsAbove`.
- The class test: `sealedInstanceTests`.
- The run-time check: what a value of a run must be to have a type (`fits`)
  and what an object has that its layouts do not say (`differsFromAll`) come
  from `tests/helpers/type-claims.ts`, which `tests/helpers/sealed-claims.ts`
  now asks too instead of having a second copy.

### The answers

- `typeOf(expression)`: the flow's `Known`, unchanged.
- `layoutOf(object)`: the fields of an instance or a literal
  (`sealedLayouts`), and for an object that exists once (a function at top
  level with static members, a prototype, a namespace literal, a built-in such
  as `Math`) each property with the one value or the one home it has; or the
  reason for none.
- `accessOf(receiver, key, isRead)`: for the receivers that the flow gives, a field at one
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
   description of a layout, no test for a spelling. Under `src/` only the
   changes of the second table; the code lines that the seam adds to the
   middle layer are offset in the files that the change touches.
6. **Cost.** The share of the flow and of the facts in the compile time of
   each program is in the result, with date and head.

## Result

Open.
