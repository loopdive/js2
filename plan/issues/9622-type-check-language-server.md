---
id: 9622
title: "js2wasm types and a language server: show which types the compiler can tell while a file is written"
status: in-progress
sprint: current
created: 2026-12-25
updated: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler, cli, tooling
language_feature: n/a
goal: performance
related: [9476, 9513, 8839, 8944]
origin: "Project lead, 2026-12-25: a type checker for JavaScript that shows while a file is written where our compiler can recognize the types and marks those it cannot, as a language server for VS Code and as a command that agents can run"
---

# #9622 — Show the types that the compiler can tell, without a compile

## Problem

The performance report (#9476) says what the compiled code does not know, after a compile that takes 45 s for Acorn. The
types view (#8839) needs three preparations of the program and is a script of this repository. Neither helps while a file
is written, and neither says where to begin.

## Implementation Plan

- The analysis on the source (`src/ir/analysis/object-flow/`, #8944) needs only the front end. No second analysis.
- `src/type-check/check-types.ts`: one file in, all places with their types out. `unknown-causes.ts` groups the unknown ones
  by origin, `unused-types.ts` joins them with the measured times of a performance report.
- `type-report.ts` and `cli-types.ts`: `js2wasm types`. `language-server/`: `js2wasm lsp`, with the check in a thread that
  gives up once the text has changed (`knownTypesWhile`).
- `packages/vscode`: the extension. It only starts the server, which is bundled with it.
- Duplicates removed: `typeName`, `withoutInt32` and `closingParenthesis` of the types view move to `src/` and are shared.

Acceptance: the same types as the compiler's own front end gives; an answer while typing in small files; no module of the
compiler's output changes.

## Result (2026-12-25, main d281d98a, 4 cores)

- Server, text changed to diagnostics, with a pause of 0.15 s included: 34 lines 0.16 s, picomatch `parse.js` (27 kB)
  0.4 s, Acorn (230 kB) 3 s.
- Tried in VS Code 1.117 (code-server) with the packaged extension.
- Acorn as a program (`run()` parses its own source), WasmGC, 200 runs: of 19,384 expressions that run, 83 % have one
  type, 17 % one of several, 29 are unknown. The slow operations of the compiled code whose report names a value stand for
  56 % of the time; at those with 36 % the source shows exactly one type, with another 13 % one type besides null and
  undefined. So for Acorn the types are found but not used.

## Imports across files (2026-12-26)

Built on PR 9356, whose analysis takes all modules of a program together (#9165, `program-modules.ts`).

- `program-files.ts` reads the entry and what it imports, with the resolver of the compiler and with the text that an editor
  holds. It rewrites nothing, so places stay places of the files.
- New for the analysis: `allowsMissing` takes a program in which an import is not among the modules. A compile never sets it.
- The server checks a document again when a file that it imports changes.
- `import { parse } from "acorn"` with one call: 0 of 19,225 expressions of Acorn 8.16 unknown, instead of 60 % for Acorn
  alone as a library. 4.3 s for the command.

## Guesses and declarations (2026-12-26)

Asked for by the project lead: take it that other code uses the exports as the library does, and use the declarations of
packages, fetched where they are missing.

- The analysis stays as it is. `guessed-program.ts` writes a second program: an entry that uses the exports, and a module
  for each import that has declarations and no code. What only its analysis knows is a guess. It carries the reason why
  nothing is proven, which names the parameter or the exported object, and the report names the declarations.
- `outside-use.ts`: without declarations, the entry calls what the library never calls, with unknown arguments.
- `declarations.ts` finds declarations: beside the file, in the package, in `@types`. `declared-values.ts` turns a type
  into code that makes a value of it, `declared-uses.ts` an export into calls or into a module. No library of TypeScript
  is needed, and properties that the program never names are left out.
- `fetched-types.ts` lets npm install `@types` into a cache, without scripts.
- Acorn 8.16 as a library, expressions unknown: 60 % proven only, 12 % with guesses, 0.7 % with its declarations.
- Bug found in #9165: `const same = imported` counted as unknown and hid that `same` is the imported object. A program that
  then converted `same` to a string trapped. Fixed in `evaluation.ts`, with a test.

## Guesses from use (2026-12-26)

Asked for by the project lead: guess the types more aggressively.

- `use-graph.ts` collects what the code does with a value, through variables, calls, results and properties, with the
  evidence in `use-evidence.ts`. `usable-values.ts` writes code that makes a value with those uses.
- `outside-use.ts` calls exports with such values, and also what the results hold. `guessed-files.ts` puts them in the
  place of JSON texts, undeclared global names, imports without code and namespaces, without moving any offset.
- `guesses.ts`: where the second analysis loses a value too, its use alone says the type.
- Check against real runs: 11 packages with every function instrumented, parameters that are not proven. Right 1,658 of
  1,965 (84 %; before 305, 16 %), wrong 145, unknown 162. A guess of several types counts as right if it contains all
  that came. The rules were tuned on these packages. In 6 others: right 164 of 202, wrong 32, unknown 6; 11 of the wrong
  ones are typed arrays that count as lists here. No proven type was wrong in any run.
- Acorn 8.16 as a library without its declarations: 0.7 % of the expressions unknown, as with them. Time as before.

### Typed arrays, and the guesses for the compiler (2026-12-26)

Asked for by the project lead: guess typed arrays too, and use the guesses.

- The object flow takes what `new Uint8Array(4)` makes for unknown. `typed-arrays.ts` writes a class for each typed
  array into the second program, which the flow follows like any other class.
- Evidence of a `Uint8Array`: `subarray`, `byteOffset`, elements that bit operations take or give. `instanceof` and
  comparisons name others.
- The use graph moved to `src/ir/analysis/value-uses/`, so that a compile can ask it: `ValueGuesses` answers for a
  parameter, a variable, a result or an expression with the kinds, where each comes from (`callers`: code inside passes
  such values; `use`: only the use tells), the fields that are read of an object, and whether a list holds numbers. It
  needs only the `KnownTypes`, checker and exports of the compile, no second program, and reads nothing before the
  first question. `given-kinds.ts` finds what the calls inside pass, typed arrays included.
- Test and fallback in the generated code are the work of issue 9569.
- Same check as above. The display: right 1,664 of 1,965, wrong 140, unknown 161; in the 6 other packages right 171 of
  202, wrong 26, unknown 5. `ValueGuesses`: right 1,563, wrong 181, unknown 221; in the 6 others right 163, wrong 33,
  unknown 6. No proven type was wrong.
- By kind and origin, right of all (17 packages): number 240 of 246 (`callers`), 115 of 130 (`use`); string 134 of 146,
  136 of 169; object 190 of 196, 340 of 357; function 43 of 53, 62 of 68; `Uint8Array` 9 of 9, 29 of 37; other array
  68 of 79, but only 66 of 110 by use.
- Cost on Acorn: about 0.15 s for all 464 parameters, of a compile of 53 s (measured once, 4-core box).

## Limits

- Values in place of a rest parameter are left out, and what TypeScript computes, such as a mapped type, is unknown.
- What the code only hands on, and what comes from cycles of imports, is unknown.
- Properties are linked by name, whatever object they belong to: two that share a name can give each other a wrong guess.
- A value with several unknown sources names the first.
- The time of a function is split evenly among its slow operations.
