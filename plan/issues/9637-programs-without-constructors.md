---
id: 9637
title: "Prepared path: the types of the whole program are used where it has no constructor of its own"
status: in-progress
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [8369, 8948, 9044, 9115, 9433, 9445, 9500, 9611]
---

# #9637: known types for programs without constructors

## Problem

The analysis of the whole program (`src/ir/analysis/object-flow/`) gives structs for constructors and literals (#8948,
#9433), arrays that hold numbers (#9115) and typed locals. `sealedProgramFacts` runs it only where the program has a `new`
of a constructor of its own. A program that only makes literals, arrays and closures gets none of it: a loop over
`{ a, b }` takes 233 ms where the same loop beside an unrelated class takes 14 ms.

## Implementation Plan

Structure: no new module. The gate in `sealed-program.ts` goes, and what it hid is fixed where it belongs.

- `src/ir/classes/sealed-program.ts`: `mayHaveSealed` is removed, also in the form of #9611, which added a program's literals
  beside its constructors. `areWorthStructs` alone decides. Only a build without optimizers (#9354) still looks for a
  constructor first (`makesInstances`).
- `src/ir/classes/sealed-shapes.ts`: the ids of the header and of the two array classes belong to the program's first unit,
  because there may be no constructor. A program without any unit gets no structs.
- `src/ir/classes/proven-array-sites.ts`: `besideVectors` takes the number vectors (#8369) out of the proven arrays (#9115)
  once for accesses, calls and makers. It replaces the question in `from-ast.ts`, which only the makers asked: `push` on a
  vector wrote into a struct that it is not, and the program trapped (main has this in programs with a class).
- `src/ir/classes/sealed-instances.ts`: parameters have the storage of their type in every program, not only beside a
  proven array.
- `src/ir/analysis/object-flow/`: things that the analysis took for impossible. Most of them gave wrong answers in programs
  with a class, too (checked at `30c49eb86e`, the head of PR 9356).
  - A key that is not spelled can lead from a built-in to its `constructor` and `prototype` (`Array[k]`, `[][k].prototype`).
    The value carries both, so it does not matter how the program goes on from there.
  - The global object leads to every constructor, by name (`globalThis.Array.prototype`) and under an unknown key.
  - The file can replace what iterates a built-in, or the methods of iterators and generators (`isChanged` and
    `inheritsChanged` in `objects.ts`).
  - The callback of `find` and its siblings can take away an element that is still to come.
- `src/ir/control-flow/optional-chain.ts`: the object of a link is converted once, so that the call finds its receiver.
- Two losses that the wider use uncovers:
  - `src/ir/passes/sink-boxed-numbers.ts` (#9044) moves a box into the clause of a `switch` as it does into the arm of an
    `if`; the two sides `then` and `else` become a list of lists, which removes the case split.
  - `src/ir/analysis/counter-loop-copies.ts` writes a loop twice only where the int32 counter reaches an element that is
    not one of a dynamic value: that access takes the index as a Number.

Acceptance: every program answers as Node on both backends; no program of the speed guard gets slower; the compile time of
programs that are newly analysed stays within the noise; the modules above do not grow by a second way to do something.

## Result

Base is the branch point `ab8791fc41`, x64 cloud box with 4 cores, Node 25.9, 2026-12-25 and 26. Fastest of several runs.

| Program, ms | WasmGC before | after | linear before | after | V8, first run |
|---|--:|--:|--:|--:|--:|
| literals `{ a, b }` in a loop | 233 | 14.4 | 381 | 41 to 47 | 14.0 |
| matrices as arrays of arrays | 57.6 | 39.4 | 54 | 43.8 | 48.8 |
| text scanner | 709 | 641 | 664 | 540 | 106 |
| sieve on `Uint8Array` | 247 | 262 | 327 | 305 | 62 |

- Arrays, strings and closures programs: unchanged.
- The sieve is 6 % slower on WasmGC. `narrowIntegers` picks int32 for a counter that is only used as a Number; PRs 9402
  and 9428 rework that choice, so it is left to them.
- Octane: crypto, richards, deltablue, raytrace and navier-stokes keep their bytes; splay takes 0.89 instead of 0.90 ms.
  Acorn keeps its bytes on both backends, because general objects make up too much of it.
- Compile time of seven programs, CPU ms: 162 to 154, 438 to 450, 467 to 453, 302 to 282, 303 to 320, 319
  to 324, 2633 to 2627.

**On top of #9611** (`8b39ee7762`, 2026-12-26): #9611 brings the structs for literals by itself, so that row is its gain as
well. crypto, richards, deltablue, raytrace and navier-stokes have the same bytes as there; splay is 600 bytes smaller.

## Not here

- `reachesElementsByCounter` still answers twice, for a plan and for a loop: the plan is made at the first loop of a
  function, where the names of the later loops have no kind yet.
- Dictionaries with the words `constructor` or `toString` stop with an unsupported value. main does so, too.

## Review

A review with fresh context compared about 800 small programs with Node on both backends. It found two groups of wrong
programs, both fixed here and part of the tests: files without code did not compile, and replaced iterators or prototypes
behind a key that is not spelled were not seen. Its remarks on the code are fixed as well: one filter for number vectors in
place of two questions, `entryUses` and `regionResults` in place of a second list of them, a `switch` without a default
counts as one that can match nothing, and the special case for `o[k].prototype` is gone.
