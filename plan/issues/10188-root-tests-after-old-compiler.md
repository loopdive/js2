---
id: 10188
title: "Tests that still described the older compiler, and four faults behind them"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
related: [8896, 10026]
---

# Tests that still described the older compiler, and four faults behind them

The first run of all root tests without the older compiler (issue 10026, 2026-12-27) has 2,081 failing tests, the
morning run on main had 3,351. 108 of the red files were green before. Each was run by itself and read. Four causes
are faults of the compiler; most of the other tests asked for what only the older compiler did (its WebAssembly text,
its options, its refusals).

## Implementation Plan

Faults, each fixed in the module that decides it:

- `globalThis.Deno ? globalThis.Deno.args : …` was refused although it asks first (supports-color does it).
  `src/ir-option/name-reads.ts`: `isGuarded` knows the question in this spelling too; the choice of the deciding
  expression is one function now, `questionOf`. A use without a question is refused as before.
- `return 1; const { a } = {};` was refused, `return 1; const a = 1;` was not.
  `src/ir/functions/function-hoisting.ts`: the unreachable declaration may be a pattern; every name in it has to
  meet the condition that a single name had to meet.
- `" x ".trimLeft() === "x "` was refused where a comparison made the method a value.
  `nativeStringMethod` (`src/ir/program/builtin-prototype-keys.ts`) takes the older names through
  `builtinMethodName`, the table that the other readers use. `src/ir/program/direct-string-calls.ts` keeps the name
  as written beside it: whether the program has a method of its own is asked for that one.

- `import { useState } from "react"; export { useState };` ended with an internal message where the package is not
  there. `src/ir-option/program-needs.ts`: a name that is only handed on loads its module, so the error names it.

`scripts/run-test262-fyi.mjs` counts a negative test that the front end rejects in the phase "compile" again.

Tests:

- A test that looked for text in the WebAssembly, or for a refusal, compares the program's answers with Node's.
- A test that was marked as failing and passes is an ordinary test.
- What only the older compiler had is taken out: the `link` option for Deno's modules, the notes about its types,
  `tests/issue-1135.test.ts` (an empty husk).

Left as it is: a `let` of the module whose only writer is inlined (`next(); … % modulus`, `tests/issue-9305-…`) is a
constant too late for the integer remainder, so the loop divides through i64. It was so before the older compiler left.

Acceptance: `tests/issue-10188-asked-globals.test.ts`, `tests/issue-10188-older-string-names.test.ts` and
`tests/issue-10115-unobserved-exit-lexicals.test.ts` pass; every changed test passes by itself; no gate file and no
workflow changes.
