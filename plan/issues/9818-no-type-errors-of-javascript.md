---
id: 9818
title: "TypeScript does not check the types of JavaScript files"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: checker, ir-option
goal: ir-full-coverage
sprint: current
related: [7363, 7354, 9363, 9554, 9801]
---

# #9818 — No type errors of JavaScript files on the IR path

## Problem

On the IR path js2 has TypeScript check the types of every file, JavaScript files included, twice: once for the source as
written and once for the program made of it. For Acorn that takes 571 and 497 ms and finds 491 "errors" (measured on
2026-12-26 with a timer in `getUserSemanticDiagnostics`). JavaScript has no types, and a successful result leaves these
messages out. They still did harm:

- A program compiled directly on the Prepared path was refused: `var a = 1; var b = a; b = undefined;` ("Type 'undefined'
  is not assignable to type 'number'").
- `prepared-dead-bindings.ts` keeps a file's unused code when the file has an error, and took these for errors.

## Implementation Plan

- `skipSemanticDiagnostics` gets a third value, `"of-javascript"`: the errors of TypeScript files only. The two entries of
  the IR path (`ir-option/compile.ts`, `test262-prepared-entry.ts`) use it unless the caller skips all of them.
- `getUserSemanticDiagnostics` answers for the option itself, so its callers in `checker/index.ts` and
  `language-service.ts` lose their own conditions.
- Syntax errors stay: they come from TypeScript's parser and from js2's early errors.

## Acceptance

- An invalid JavaScript program is refused as before. A TypeScript file next to a JavaScript file keeps its type errors.
- No change in emitted bytes for the proving programs that compiled before.

## Result

Measured on 2026-12-26 against main 421c1e7466:

- 4,459 test262 files with a syntax error (`language`, `annexB`), each analysed alone: only two were refused because of a
  type error and for no other reason, `arguments-object/10.5-1gs.js` and `module-code/early-strict-mode.js`, both because
  the analysis did not know that the file is strict. The public compile gives the same answer for both with and without
  this change.
- The 805 proving programs: 804 with the same outcome and bytes, and the program above now compiles. One refused program
  names its duplicate declaration once instead of three times.
- Acorn: 165 bytes fewer, as an unused function of the bridge to JavaScript goes. The compile time of 38 s varies by more
  than the second that is saved.

Left for the step that moves early errors into the parser: `export var a = 1; var public = 2;` compiles, on main too.
