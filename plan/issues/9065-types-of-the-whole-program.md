---
id: 9065
title: "IR: parameters and results stay dynamic values where the whole program proves their type"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: functions
es_edition: multi
goal: performance
related: [8886, 8968, 8944, 8948, 8885]
assignee: "ttraenkler/claude-aot"
origin: "Project lead, 2026-12-24: apply the optimizations of ahead-of-time JavaScript compilers in js2"
---

# #9065 — Types of the whole program for parameters and results

## Problem

Plain JavaScript without annotations, Prepared path, standalone, 2026-12-24, main dca3f0518: `fib(n)` takes 5 times
Node's time. #8886 types a parameter as a number where every call passes one, but

1. a **result** is never typed: `fib(n - 1) + fib(n - 2)` adds two dynamic values, each in a box;
2. a **string** parameter is never typed: `s.charCodeAt(i)` in a hash function asks for the type of `s` every time;
3. a number that comes from a **property, a closure or another function's result** is not recognised;
4. a function another module **imports** counts as called from outside.

The object flow of #8944 (`object-flow/known-types.ts`) already answers 1 to 3 for the layouts of objects, in 5 to 35 ms
per program. Nobody else asks it.

## Implementation Plan

| Step | Where |
|---|---|
| Functions the other modules export count too, unless a module is read as a whole (`import *`, `export *`, `import()`, `require`) | `src/ir/functions/calls-in-sight.ts` |
| Join `number-parameters.ts` and the object flow: number or string, for parameters and results | `src/ir/functions/proven-types.ts` (new) |
| Declare a result as well as a parameter, a string as well as a number | `src/checker/declared-types.ts` (was `declared-numbers.ts`) |
| Convert what flows into a declared type | `src/shared/passed-as-proven.ts` (was `passed-as-number.ts`), `asNativeString` in `src/ir/strings/primitive-to-string.ts` (joins two sites), `legalizeDynamicValues` |
| A string in a signature alone makes the program hold strings | `src/backend/wasmgc/program/native-string-values.ts` |

Reused: the call table of #8886, the flow of #8944, the declaring of types of #8886. No lowering arm of its own: a proven
type is an annotation without text. No second proof of what a value may be.

Kept as a dynamic value: a parameter that is assigned (what is stored would need a conversion of its own), one that a
call leaves out, one with an annotation, one whose elements are read by a key, the exports of the entry, and arrow
functions and function expressions (their calling convention is one for all closures). `export { f }` and
`export default function` do not count, only `export function`.

The flow takes one file for the whole program: another module could store a string in an object it reads. So it is asked
only where one module does all the work, and the others merely import functions and call them (the typed entry of a
benchmark). Programs of several working modules get the numbers of `number-parameters.ts`, now across modules.

### Acceptance criteria

- `fib` at Node's speed or better.
- Every program of `tests/issue-9065-proven-types.test.ts` gives the engine's answer on both backends.
- No program that compiled before is refused, and none answers differently.
- Code quality: no copy of the type flow, no arm per type in the callers.

## Result

Programs without annotations behind a typed entry, milliseconds, cloud VM, 2026-12-24, median, base dca3f0518:

| Program | Node 26 | WasmGC before | after | linear before | after |
|---|---|---|---|---|---|
| recursive `fib` | 87 | 448 | 33 | 409 | 34 |
| string building and hashing | 166 | 480 | 428 | 486 | 426 |
| 11 other programs | | | within the noise | | within the noise |

The `fib` module shrinks from 31 kB to 90 bytes.

- Same bytes for 804 of the 805 programs of `scripts/prepared-byte-identity.mts`; the other one has a typed result now.
- The 20 rows of `tests/issue-7354-*` that fail under Node 22 fail on the base as well; the other 2,055 pass.
- 170 random programs (JavaScript and TypeScript, both backends) answer as Node does.
- **Compile time:** the flow costs 4 s of the 26 to 31 s Acorn takes (230 kB), 5 to 35 ms for a small program. Its rounds
  visit every function again; a list of the functions whose inputs changed would shorten that.

A review with fresh context found three defects, all fixed here with a test each: wrong answers where a module changes
the objects of another one, a refusal where only a signature names a string, and an optional `n?: number` taken for a
number.

## Not done

- Closures: a call through a function value passes and answers dynamic values.
- A flow over all modules of a program.
- Typed arrays as parameters and results: they still become general objects.
