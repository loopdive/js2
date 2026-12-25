---
id: 8635
title: "Program image: compile a library once and append a consumer to it, smallest case from end to end"
status: done
completed: 2026-12-24
created: 2026-12-22
updated: 2026-12-24
priority: high
horizon: l
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8584, 8606, 8455, 8509, 8373]
import-cycles-allow:
  - ir->backend: 28 # 2026-12-24 (#8635): the start functions move out of program-consumer.ts into program-startup-adapter.ts, and both halves use module-boundary.ts, as the one file did.
---

# A program on a library that is compiled once

Step 4 of issue 8374. A library is compiled on its own and stored. A program is compiled against it, and its module is the
library's module with the program's functions behind it. The project lead decided on 2026-12-24 that the stored Temporal library
is wanted. Earlier plans, three reviews of them and the measurements before the merge with PR 8393 are in the history of this file.

## Implementation Plan

| Part | Where |
|---|---|
| Compile a library, compile on one | `compilePreparedLibrary` and the third parameter of `runPreparedIrPipelinePresentation` (`src/compiler.ts`) |
| The stored form | `src/compiler/program-library.ts`: an ordinary valid module, with one custom section for what the compiler has to know. Digests cover both, a damaged file is refused |
| Joining the two modules | `src/emit/append-module.ts`, on the one checked reader `src/emit/wasm-sections.ts` |
| What the library holds, and the comparison of what a program reserves with it | `src/wasm/physical/module-prefix.ts` (#8710) |
| The complete runtime both sides state | `src/ir/program/whole-runtime-objects.ts`. **A new family of built-ins does not compile without a row there** |
| Start functions of a program and of a library | `src/ir/prepared-program/program-startup-adapter.ts` |
| A library ran before the program | one mark on the program's sources (`markOnCompiledLibrary`), which the predicates in `intrinsic-prototype-writes.ts` and the proof of `Object.create(null)` answer by. No analysis asks for a library itself |

## What holds

- A program sees what the library did to a built-in, by every route: a member read, a method of a string, a pattern, an iteration.
- `instanceof`, `new C()` of a built-in held as a value, and top-level `var`s of the library work.
- The realm's repeated self-check is off in a production compile, as in the neighbouring resource owners.

## Limits

- A top-level `function`, `class`, `let` or `const` of the library is no global name of the program. A `var` is.
- What a **program** does to a built-in is not seen where the library's code already took the built-in itself.
- Jobs the library queues while it starts run before the program starts, as between two scripts.
- `new C(...list)` of a built-in held as a value aborts, without a library too.
- A library that writes one of the realm's globals by name (`globalThis.Map = …`) is refused. One that replaces it by another
  route (`Object.defineProperty(globalThis, "Map", …)`) is not recognised, and programs on it are refused or abort.
- A program that writes `x += 1` or `x++` on a library's `var` has to declare it too (`var x;`). `x = x + 1` needs no declaration.
- A literal `eval` is refused by name on every library, which may have replaced it. `new Function` works.
- A program on a library skips the last optimization passes. `emitWat` is refused.
- A program reserves and fills the runtime's functions again to compare them with the library's. That is most of the time it takes
  now (#8374, step 5).

## Result, 2026-12-24

- 805 ordinary programs have the same bytes as on main (cce0ff544b).
- The real Temporal library: 6.6 MB, built in 32 s. 72 sampled test262 files pass on it as from the text, in 814 s instead of 1,156 s of
  compile time. The table is in issue 8759.
- **Independent review** (two fresh agents) found programs that did not see what the library had changed: built-ins in methods of
  strings, patterns and iteration, `Object.create(null)`, the prototypes of BigInt and Symbol, unread `var`s. It also found a number
  array with `push` that was refused even without a library, and a number buffer whose key could collide with the library's. All are
  fixed and have a case in `tests/issue-8635-program-on-compiled-library.test.ts`, except the last, for which no failing program was
  found.
