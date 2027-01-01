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
budgeted layers, until the answers carry. One concern per module, all under
`scripts/lib/value-census/` unless a path says otherwise:

| files | concern |
| --- | --- |
| `scripts/value-census.mts`, `options.mts` | the command: programs in; the table, the checks, the spellings and JSON out; the status; what its command line asks for and refuses |
| `front-door.mts`, `benchmark-door.mts` | one program through its own front door, in a process of its own: the compiler's command line for a file, the harness of the benchmarks for Acorn of the speed guard and for Octane; and what such a compile left for the census |
| `hook.mts`, `asked.mts`, `observe.mts` | loaded into that process: the census of the program that the command compiled, written when the command ends; what the command and the hook say to each other; each compile as the census sees it (the analysis that it lowered with, the IR that it handed to its backend) |
| `answers.mts`, `object-forms.mts`, `property-places.mts`, `property-holders.mts`, `call-targets.mts` | the prototype: `typeOf`, `layoutOf`, `accessOf`, `targetsOf`, with `keysOf` and `instanceTest`. What is known of the objects that one place makes, where an access finds its property and in which object a lookup ends, which functions a call can run |
| `questions.mts`, `place-answers.mts` | which questions each typed operation asks, and whether the answers name one form for all that reaches it, with the reason where they do not |
| `places.mts`, `code-proofs.mts`, `census.mts` | the places of a program's own files and their texts; what the finished code does at each, read by the report's own `provenOperations`; one row for each place |
| `table.mts`, `spellings.mts` | rows to sums, to the table and to the reasons behind its differences; the census of one spelling of a program against another, paired by the whole text of a place |
| `stated-facts.mts`, `both-ways.mts` | every part of today's facts and every field of their statements, named as compared or as not compared with the reason, in tables that do not typecheck when the facts gain one; where the facts state something; how what the facts state and what the answers imply are held against each other, at every node and field by field |
| `todays-facts.mts`, `todays-structs.mts`, `todays-accesses.mts`, `todays-calls.mts`, `todays-constructions.mts`, `todays-arrays.mts`, `todays-bodies.mts` | whether today's facts follow from the answers under today's decision, each part derived anew and compared both ways: the structs with their objects, layouts and what they keep above; the accesses, choices, definitions and kept reads; the calls, with `super(…)`; the constructions, literals and instance tests; the accesses of proven arrays; the bodies that the statements run |
| `run-check.mts`, `run-source.mts`, `run-realm.mts`, `run-watch.mts`, `probes.mts` | the check on a real run: the program as Node runs it, the realm that it runs in, and how a value of the run reaches the check |
| `claims.mts`, `checking.mts`, `value-claims.mts`, `access-claims.mts`, `call-claims.mts` | what each answer claims of a run, and what a claim is held against a run with: of a value, of a member access, of a call |
| `run-members.mts`, `run-operands.mts`, `arrays.mts` | what a run has at a member access; the value of an operand, also of one that is the target of a store; the arrays of a run that the answers give a kind, when a claim meets them and when the run is over |
| `births.mts`, `instances.mts` | which object of a run stands for one of the analysis, which code made an object, and the objects that a claim took for those of a layout |
| `time-command.mts`, `times.mts` | where a compile spends its time |
| `checks.mts` | what each check says of a program (its run, today's facts, the compiler's report, another spelling), which of them fail the command, and what of today's facts no answer is held against |
| `scripts/lib/run-values.mts`, `scripts/lib/run-lookup.mts`, `scripts/lib/wrapped-source.mts`, `scripts/lib/erased-types.mts` | shared with the tests and the type view: whether a value of a run is what the analysis states of it; what an object of a run has under a key, found without running code of the program a second time; a text with calls around its expressions; a text without its type annotations |
| `tests/issue-10777-value-census.test.ts`, `-census-answers`, `-census-command`, `-census-spellings` | the criteria below on small programs: the census and the seam; the answers themselves; the command, its statuses and what a compile leaves; the spellings |
| `tests/issue-10777-census-run.test.ts`, `-census-run-members`, `-census-run-arrays`, `-census-run-limits` | the run against true answers and against each false one: values, calls and instance tests; member accesses; arrays; a run that shows less than all |
| `tests/issue-10777-census-facts.test.ts`, `-census-facts-structs`, `-census-facts-answers` | today's facts against the answers: each field of each statement falsified, and each statement removed; the structs, the bodies and `super(…)`; each of the six answers falsified |
| `tests/helpers/value-census.ts`, `census-claims.ts`, `census-programs.ts` | a compile as the harness of the benchmarks makes it, with its census, run and comparison; answers changed by hand into a false claim; the programs that several tests analyse |

Under `src/`:

| file | change |
| --- | --- |
| `src/ir/classes/sealed-program.ts` | the seam `subscribeObjectAnalysis`: every compile that asks for the facts of its objects tells a listener the known types, the vector test and the facts (also where the program is not worth structs), or that it has none |
| `src/ir/core/subscribers.ts`, `src/ir/prepared-program/program-observation.ts` | the list of listeners behind this seam and behind `subscribePreparedIrProgram`, which had its own. The number that an observation gave its program (`programId`, `preparedIrProgramObservationId`) had no reader and is gone: a listener has the program itself |
| `src/ir/classes/sealed-instance-tests.ts` | `sealedInstanceTests` takes what counts as an object that a class test tells from the rest, so that the census asks it for every object with a form; two lazy values use `lazily`; the strict comparison is spelled as in its siblings |
| `src/ir/analysis/object-flow/functions.ts`, `src/ir/classes/general-uses.ts` | `runsReceiver` says whether a built-in runs its receiver (`call`, `apply`); `general-uses.ts` asks it instead of a pattern of its own |
| `src/compiler/typed-operations.ts` | `EQUALITIES` and `LOGICAL` are exported instead of being spelled a second time in the tool |

Outside `src/`, in files of other lanes: `benchmarks/speed-guard/programs.mjs`
gets `benchmarkNamed` (a benchmark of Octane by its name),
`scripts/lib/type-view/spots.mts` reads its texts through `erased-types.mts`,
and `tests/helpers/type-claims.ts`, `tests/helpers/sealed-claims.ts` and
`tests/helpers/array-claims.ts` ask `run-values.mts` and `wrapped-source.mts`
instead of holding these helpers (the last one its check of an array at the
end of a run, `differsAtEnd`).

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
  layout: a field of an answer names the flow's `SealedLayout`, and an array
  its `ArrayKind`.
- What an instance inherits: `inheritedValue` (`sealed-constructors.ts`),
  `accessorsAbove`, `settledPrototypes`.
- The class test: `sealedInstanceTests`.
- The names that a computed key can mean: `KnownTypes.keysOf`, and
  `spelledKey` of `general-uses.ts`.
- The run-time check: what a value of a run must be to have a type (`fits`)
  and what an object has that its layouts do not say (`differsFromAll`) are in
  `scripts/lib/run-values.mts`, which `tests/helpers/type-claims.ts` and
  `tests/helpers/sealed-claims.ts` ask too instead of each having a copy.

### The answers

The interface is `Answers` in `answers.mts`. Each answer is asked with a value
of the flow (`Known`), so that a consumer can ask it of a narrower value than
the one at a node.

- `typeOf(value)`: the flow's type of the value as a field would hold it
  (`FieldType`), with the kinds of value that an operation has to tell apart.
- `layoutOf(object)`: the fields of an instance or a literal
  (`sealedLayouts`), the kind of a proven array, a member of the language by
  its path, or an object that exists once and whose properties the file names
  (a function at top level with static members, a prototype, a namespace
  literal); undefined where the object has no form.
- `accessOf(receiver, key, isRead)`: every place that the access can find the
  property in, over all that reaches it: a field of a layout, a property or an
  accessor of one object, what every such value finds above itself for good,
  an element of an array of one kind or of a text, a member of the language;
  with the reasons for the values that have no place, whether null or
  undefined gets there, and whether the access can run code of the program.
  Whether the receivers are structs is no input.
- `targetsOf(callee, isNew)`: the functions that the call can run, whether it
  can also run one that nothing names, and whether it can throw.
- `keysOf(access)`: the names that a computed key can mean, with one name for
  all elements; `instanceTest(test)`: `sealedInstanceTests` for every object
  with a form.

Nothing in the answers tests how a class or a function is spelled, whether
code runs once, or what a bundler is called. A verdict of the census
(`place-answers.mts`) rests on an answer alone, so that a run can show it
wrong.

### Steps

1. The seam, the front doors and the code proofs: the tool reproduces the
   scratch census (same counts on the nine Octane programs).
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

Not finished. The work is paused since 2027-01-01 (project lead: land what is
finished, then pause). This branch holds the state; it has no pull request.

### State on 2027-01-01

Built: the seam, the front doors, the answers, the census, the check on a real
run, the comparison with today's facts and the comparison of spellings (steps
1 to 4). The tool, its tests and their helpers are 5,575 code lines in 65
files by the repo's counter (`scripts/lib/line-counts.mjs`); no module that
this issue adds is over 230.

Checked on this state, against main `5f209a9944`: the TypeScript 7 typecheck of
the repository and of the tool, lint, format, the source gates (layer budget:
middle -5 code lines) and the eleven test files of this issue.

Not checked on this state, so no acceptance criterion is claimed yet:

- the runs on Octane, the bundles and Acorn behind criteria 1 to 4 and 6. Runs
  on an earlier state of the same day ended with status 1 for earley-boyer and
  for the spelling runs of deltablue, json, storage, cd and havlak. Their
  output is not read: a fault of the prototype, of the check, or a true
  difference;
- the test files of other lanes that use the helpers changed here
  (`tests/helpers/type-claims.ts`, `array-claims.ts`, `sealed-claims.ts`);
- that the emitted Wasm is byte-identical with the changes under `src/`;
- the TypeScript 5 typecheck;
- main, which has moved on since `5f209a9944`.

### Adversarial review

Three reviews so far. The third (head `71e63e9a4d`) said the quality goal is
not met and named ten findings; size, layering and the seam under `src/` were
in order. On this state:

- findings 2 to 6 and 8 to 10 are fixed or rebutted in the code and the tests;
- of finding 1 one assertion is missing: the command test does not yet show
  that `--why` prints what of today's facts no answer is held against, and the
  rows of a spelling that have no partner;
- finding 7 is open: the tests notice too few faults that are put into the tool
  by hand. 464 such faults are written, one changed line or condition each. Of
  the first 109, run against the test files of their module, the tests noticed
  85 and missed 23, and one ended a test worker for lack of memory instead of
  failing an assertion. The missed ones are in the claims of a member access
  (private names, a field that starts on the prototype, accessors of the
  language, elements of a long array), of an instance test and of a call with
  unnamed targets, and in the targets of a class called without `new` and of an
  open callee. The other 355 are not run.

Two suspicions of the review are neither confirmed nor refuted: that the check
against the compiler's report passes equal counts at different places, and that
three tests of "a call through `call` or `apply`" can disagree.

### What is left, in this order

1. Run the missed faults against all eleven files and the other 355 faults;
   add a test for each fault that stays unnoticed and is not equivalent.
2. Merge main; the runs for the criteria, the gates, the byte comparison and
   the helpers' users on that state.
3. The fourth review, which also asks whether a special case here can be one
   general rule; its findings; the figures here and in the parent; the PR.
