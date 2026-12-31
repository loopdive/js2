---
id: 9902
title: "The source text of a function is kept only if a function object of it can become text"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8853, 8944, 8948, 9117, 9857]
---

# #9902 — Function texts that nothing can read

## Problem

`String(f)` gives the source text of `f`, so a program keeps the text of every function. #8853 drops all of them where no
code of the module reads one. That fails as soon as one place converts an unknown value to text, which every real package
has: bundled Acorn keeps 401 KB of texts, 22 % of the module, and never makes a function into text.

## Measured before (2026-12-26, main 611d14cef, no wasm-opt, an input that is unknown while compiling)

| Bundle | Module | Function texts |
| --- | --- | --- |
| Acorn | 1,832 KB | 401 KB |
| semver | 1,818 KB | about 340 KB |
| marked | 1,307 KB | 23 KB in constants, 170 KB with the code that builds them |
| redux | 435 KB | about 20 KB |

## Implementation Plan

The object flow of the whole program (#8948) knows which objects can be converted (`Conversions`, #8944). The question
"can this function become text" belongs there.

- `src/ir/analysis/object-flow/conversions.ts`: `textsOfFunctions()`. A function can become text if a conversion gets it,
  if a conversion gets an array, an error or another object whose text comes from what it holds and the function is in
  there, if a built-in gets it that may unpack its arguments, or if code outside the file has it. `LEAVES_HELD` lists the
  built-ins that turn into text at most what they get itself; all others count as unpacking.
- `whole-program.ts`: the flow now runs to its end also where layouts turn out to be impossible, and `hasLayouts` says
  what the end of the flow said before. It also runs for a JavaScript file with long functions but no constructor.
- `sealed-program.ts` hands the answer on as `ProgramObjectFacts.becomesText`.
- `emitFunctionObjectInit` passes null as the text. If the answer were wrong, reading the text aborts loudly; it never
  gives a wrong text (`heldText` in `source-function-object-bodies.ts`, which replaces three ways to read that slot).
- Reused: the flow, its conversions, and the one initializer `js.object.init-source-function`.
- The rule of #8853 stays for programs whose flow is not known (TypeScript helpers, dynamic scopes).

Acceptance:

1. Texts stay, equal to Node's, for each way of `tests/issue-9902-function-texts.test.ts`; they are gone where only another
   function becomes text. Both backends.
2. Acorn's module is at least 20 % smaller and not slower.
3. Quality: one question, asked in the module that owns conversions; no second list of converting built-ins.

## Result

Built with -O3, input unknown while compiling, 2026-12-27, against main 1bcc9532c:

| Bundle | Before | After | Functions that keep their text |
| --- | --- | --- | --- |
| Acorn 8 (esbuild) | 1,472,888 | 1,070,771 (-27 %) | 4 of 353 |
| Acorn with its own source as input | 1,976,892 | 1,563,898 (-21 %) | |
| marked | 1,079,865 | 908,299 (-16 %) | 4 of 133 |
| redux (no wasm-opt) | 293,445 | 263,117 (-10 %) | 0 of 22 |
| semver (no wasm-opt) | 1,521,828 | 1,487,213 (-2 %) | 149 of 185 |

Acorn parses itself as fast as before: median of 12 interleaved runs 19.41 against 19.43 ms. Building takes as long.

### What the measurements and the review found

- `js.object.init-function` for the functions without a text made two kinds of pending function objects, and every read
  of a function's property tested for both: Acorn 3 % slower. With one initializer and a null text,
  `cursor-method-tags.ts` refused the null, which cost the scanner its fast path: 7 % slower, until it allowed null.
- A getter that a conversion runs (`message` of an error, an index of an array, `toString`) was never run by the
  analysis, also on main. Such objects now count as touched from outside.
- `__lookupGetter__` gave an unknown value instead of the getter.
- A module that imports its own namespace counted as one whose exports nobody reads before it has run.
- The last analysis of a program was kept without the build preference it was asked with.

## Not covered

- An export with an `any` parameter: js2's own host glue may set a property on any value, so every built-in counts as
  unknown and every function as handed out. All texts stay.
- esbuild's CommonJS wrapper takes its function out of an object under a name that is computed; semver keeps 149 of 185.
- Seen on the way, also on main: `value[name]()` aborts for a built-in method whose name no code spells.
