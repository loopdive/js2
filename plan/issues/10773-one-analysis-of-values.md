---
id: 10773
title: "One analysis of values, representation decided after it"
status: in-progress
created: 2026-12-31
updated: 2026-12-31
assignee: ttraenkler/claude-slim-down
sprint: current
priority: high
horizon: xl
feasibility: hard
reasoning_effort: max
task_type: architecture
area: compiler
goal: compiler-architecture
related: [8948, 9445, 9513, 9637, 9698, 9782, 10761]
---

## Problem

Project-lead decision of 2026-12-31 (all six steps of the proposal to slim the
compiler down and prove more), step 5:

> The starting point is today's analysis on the source. The prototype settles
> whether it can become the only source of knowledge about values, or whether a
> new module after Porffor's pattern is shorter. It answers the same four
> questions as today: which type a value has, which layout an object has, what
> an access looks like and which functions a call can reach. So the consumers
> can move one at a time. Only when the prototype carries does the middle move,
> and with each move the old analysis behind it is deleted.

The yardstick of the decision: the prototype proves on Octane and "Are We Fast
Yet" at least as many places as today's analyses. The three class spellings of
step 1 (class expressions, esbuild's `__commonJS` wrapper, an own class named
`Set`) are its first tests: they have to fall out without a handling of their
own.

This issue is the parent. It holds the measured starting point, the target
structure and the list of children. Each child has its own plan and result.

### Where knowledge about values is made today

Sizes on main `50839c28ae` (2026-12-31), code lines as the line gate counts
them (`node scripts/check-loc-budget.mjs --layers` for the layers, the same
counting per folder):

| part | files | code lines |
| --- | ---: | ---: |
| the analysis on the source, `src/ir/analysis/object-flow/` | 80 | 9,143 |
| facts for each place, `src/ir/classes/` (`sealed-*`, `proven-array-*`, `general-*`, `kept-*` and five more) | 47 | about 4,950 |
| the other analyses and passes on the IR, `src/ir/analysis/` and `src/ir/passes/` without the object flow | | about 30,700 |
| the middle layer in all, `src/ir/` | 1,178 | 148,494 |

1. **The object flow** runs the whole program abstractly, with call contexts.
   It knows for each expression the set of its types (`Known`) or says why not
   (`open`), and `sealed-layouts.ts` in the same folder states the fields of
   every object, or the reason for none, without choosing a representation.
2. **The facts** in `src/ir/classes/` turn this into what the lowering reads at
   each place (`SealedView`: accesses, calls, constructions, instance tests and
   so on). The four questions are closures inside `factsWith` in
   `sealed-facts.ts` (`accessOf`, `accessAt`) and inside `sealedInvocations`
   (`targetsOf`). They answer only for instances whose constructor became a
   struct, and the whole result is dropped unless the program as a whole is
   "worth structs".
3. **The stages on the IR** derive kinds of values a second time, each for one
   function: ranges, integer slots, operands, guessed parameters.
4. **The report** runs the object flow once more with other assumptions
   (`reportedTypes`).

### Measured before planning

A census on main `50839c28ae`, 2026-12-31, of every operation of a program's
own source that needs a type (`typedOperations`, the unit of
[#9513](https://js2wasm.loopdive.com/dashboard/issue.html?slug=9513-type-shares)).
For each place it reads two things from one and the same compile: what the
finished IR does there (the reading of the performance report,
`provenOperations`), and what the object flow of that compile knows there. The
nine Octane programs go through the front door of the Octane harness, the eight
"Are We Fast Yet" bundles through the one of the command line with the
website's flags (`--target wasi -O --ir`), Acorn as the speed guard compiles it.
The tool and its rows are scratch until
[#10777](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10777-answers-without-the-struct-decision)
lands it.

| programs | places | report says proven | finished code proves | flow knows one form | flow leaves open |
| --- | ---: | ---: | ---: | ---: | ---: |
| Octane, 9 | 22,005 | 10,001 (45 %) | 15,344 (70 %) | 17,182 (78 %) | 11 |
| "Are We Fast Yet", 8, as bundled | 3,520 | 364 (10 %) | 540 (15 %) | 3,095 (88 %) | 8 |
| the same 8, three spellings rewritten by hand | 3,380 | 1,682 (50 %) | 2,577 (76 %) | 3,025 (89 %) | 8 |
| Acorn | 6,539 | 4,116 (63 %) | 4,517 (69 %) | 5,132 (78 %) | 97 |

"One form" means: every value that reaches the place is known, and they all
have one type, one layout or one function. "Finished code proves" is the
report's reading with the two counting errors below removed.

Findings:

1. **The analysis already knows; the knowledge is lost after it.** The flow
   leaves under 1 % of the places open. In the bundles as shipped it knows one
   form at 79 to 92 % of the places of each program, and the finished code
   proves 9 to 24 % (mandelbrot 70 %). The flow's share is the same in every
   spelling of a program within three points. The finished code moves from
   15 % to 76 % when the three spellings are rewritten. So the three cases are
   lost where the representation is decided, not in the analysis.
2. **Where it is lost.** Of the 2,980 places that the finished code of the
   bundles does not prove, the flow has one form at 2,615, and today's facts
   state something at 24 of them. The decision is taken for the whole program
   and for the whole class:
   - no analysis at all unless the program may have layouts
     (`mayHaveLayouts`, `hasLongFunctions`), and it ends early when three
     quarters of the constructors of a large program are refused;
   - `sealedFacts: facts.areWorthStructs ? facts : undefined` in
     `sealed-program.ts`: one threshold (`MOST_GENERAL`) drops every fact of the
     program;
   - one use that a bare struct cannot answer takes the struct from every
     instance of the constructor (`general-uses.ts`), and seven kinds of use
     take it from every constructor of the program (`areAll`);
   - a constructor counts only if it is "plain" (`isPlainConstructor`,
     `isPlainClass`), has one prototype object that exists once
     (`hasOnePrototype`, `isOnlyOne`), and its names can become globals
     (`namesOfOneRun`, `isAtTop`): these tie the proof to code that provably
     runs once, which a wrapper function hides.
3. **What is left where structs are in use.** On Octane the flow has one form
   at 2,722 places that the finished code does not prove. 1,477 of them are in
   regexp, nearly all on texts: the flow knows the receiver is a string, the
   lowering tests it again. Of the rest, 481 are fields and methods of
   instances where today's facts do state something and the finished code
   still tests or looks up (cause not looked at yet), 168 are stores into
   arrays, and about 280 are arithmetic and comparisons on numbers.
4. **Where the flow knows all types but no single form** (Octane 22 %, Acorn
   20 %, the bundles 11 %): function objects and prototype objects in set-up
   code at top level (`X.prototype.m = function …`, 12.8 % of the Octane
   places), instances with a deleted property (2.6 %), arrays written as
   literals (1.6 %), in Acorn objects that a `for…in` walks (9 %). The
   finished code proves 884 of these places on Octane (4 %), mostly static
   members of functions that exist once: the answers have to cover objects that
   exist once, and calls with a few known targets.
5. **The yardstick itself counts wrong in two ways** (report of #9513,
   `reportedProgram` in `src/compiler/program-performance-report.ts`). A direct
   call of a body that the compiler derived from the program's own function
   (roles `sealed-body`, `lifted-closure`, `parameter-guess`) counts as a
   general call, because only `inventory.allUnits` are taken as the program's
   functions. And direct code behind a test whose other arm only throws or
   fills a cache counts as dynamic. With both removed the nine Octane programs
   read 60 to 84 % proven instead of 9 to 71 % (earley-boyer 77 % instead of
   9 %). The owner of the report is told; the census applies both corrections
   itself until the report does.
6. **The same file gets structs through one front door and none through
   another.** The rewritten nbody gets five sealed constructors through the
   command line and none through the entry that the Octane harness uses, with
   the same target. The cause is not found yet.

Lessons of earlier work that bound this one (project memory, 2026-12-26 to
12-31): known types alone do not make code faster, they pay with fixed fields;
a prototype method that becomes a known closure costs Acorn its receiver caches
(20.8 to 31.4 ms); making the flow strict for every key that is not spelled
made crypto compile for over ten minutes.

## Target structure

- **One source.** The object flow is the only place that knows about values.
  It is asked through one interface with the four questions under the names
  agreed on 2026-12-26: `typeOf`, `layoutOf`, `accessAt`, `targetsOf`. The
  answers are stated for every place and every object. They do not depend on
  which representation an object gets, on how a class is spelled, or on
  whether code runs once.
- **One decision after it.** A separate step reads the answers and chooses,
  for each object the analysis tells apart, a struct, an object with a shape
  behind one test (step 4 of the proposal), or a general object; and for each
  place direct, guarded or general code. Every condition of today's decision
  (finding 2) becomes a named input of this step with its measured reason, so
  that it can be relaxed alone.
- **Consumers move one at a time**, and the derivation behind each is deleted
  in the same change. First the facts of `src/ir/classes/`, then the stages on
  the IR that derive a kind again, then the report's second run.
- **A layout belongs to the place that makes the objects, not to one class
  object.** Where the class object exists more than once (a class in a
  function that runs more than once), the fields are the same and only the
  prototype differs. Today that takes the struct away; the decision step may
  keep the fields fixed and read the prototype from the instance. Whether that
  holds is one of the prototype's questions.

A new module after Porffor's pattern is not built in the prototype. Porffor's
analysis is short (455 lines for the description of a value, 3,605 for the
analysis) because it runs on an untyped graph that is lowered before any
layout is chosen. Our lowering needs the layouts first, so the same pattern
would mean a new untyped stage below it, which is the move itself. The census
gives no reason for it on the side of knowledge (finding 1). The prototype
adds the two measurements that could still speak for it: the share of the
flow in the compile time, and the size of what remains after the first move.

## Children

| issue | what | state |
| --- | --- | --- |
| [#10777](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10777-answers-without-the-struct-decision) | prototype: the four answers without the struct decision, the census as a tool, the run-time check of the answers | in progress |
| next | `sealed-facts.ts` asks the answers: emitted Wasm byte-identical, the closures in `factsWith` go | after the prototype carries |
| next | the decision per object instead of per program, one condition at a time, each measured on Octane, "Are We Fast Yet" and Acorn | after that |
| next | the stages on the IR that derive a kind again ask the answers, and the report reads the compile's own flow | after that |

Each later child gets its id from the allocator when it starts.

## Rules for every move

- **Measured against the census** on Octane, "Are We Fast Yet" in every
  spelling, and Acorn: no place that was proven is lost, with the date and
  head of both runs.
- **Sound on real runs.** The answers are compared with the values of a run of
  each program at every place (the method of `tests/helpers/sealed-claims.ts`).
- **Byte-identical where it only moves.** A move that changes no decision
  keeps the emitted Wasm of Octane, Acorn and the equivalence corpus.
- **No loss in speed.** `pnpm run check:speed` before and after each move that
  changes a decision.
- **The middle layer shrinks.** Each move removes more code lines from
  `src/ir/` than it adds; the line budget per layer
  ([#10761](https://js2wasm.loopdive.com/dashboard/issue.html?slug=10761-layer-line-budget))
  shows it. The prototype and the census live under `scripts/` until then.
- **Owners.** `src/ir/classes/sealed-*.ts` and the class proofs belong to the
  lane "Speed up Acorn against V8", arrays of numbers to "Speed up number
  arrays and array methods", shapes to "Catch up with Bun AOT". A move in their
  files is agreed on coordination PR #8775 first.

## Acceptance criteria

- The prototype answers one form at no fewer places than the finished code
  proves today, on each program of the census, and the three class spellings
  need no handling of their own.
- After the moves: one module answers the four questions; no consumer derives
  a type, a layout, an access or a call target by itself; the facts of
  `src/ir/classes/` are the decision and nothing else.
- Code quality: one concern per module, no test for a spelling or for the name
  of a bundler anywhere in the answers or the decision, and fewer code lines in
  `src/ir/` after each move than before it.
