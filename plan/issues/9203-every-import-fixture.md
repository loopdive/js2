---
id: 9203
title: "test262: every module an `import()` names is in the program"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: conformance
area: runner, ir
language_feature: dynamic-import
es_edition: ES2020
goal: ir-full-coverage
sprint: current
loc-budget-allow:
  # 2026-12-25: +2, the direct-call plans take the startup order and the deferred modules, two arguments.
  - src/ir/prepared-program/program-source.ts
related: [1696, 8894, 9014, 7363]
---

# #9203 — Every module an `import()` names is in the program

## Problem

22 ES2020 files did not pass on the IR path only because the module was not in the program (CI's IR run of main
`3c14229844`, 2026-12-24):

- 18 files `eval-script-code-host-resolves-module-code` were skipped (#1696). The reason has gone: the Prepared path
  finds fixtures beside the test since #8894.
- `import(x + "_FIXTURE.js")`: the fixture graph held only names the source spells whole (2 files).
- `eval("import('./m.js')")`: the eval's text joined the program as `<eval:0>.js` at the root, so `./m.js` was looked up
  there (1 file).
- A Script that `import()`s its own file runs it once more, as a module. The program held the Script only (1 file).

## Implementation Plan

- `tests/test262-runner.ts`: the skip goes, and its line in `CLAUDE.md` and the handbook.
- `scripts/test262-fixture-graph.mjs`: a computed specifier may also name the fixtures in the test's directory whose end the
  source spells, and a Script that imports its own file gets it as a module.
- `src/ir/eval/literal-dynamic-code.ts`: the script of a literal text lies in the directory of the file that holds it.
- `src/shared/contracts/typed-module.ts`: `moduleBesideScript` names a module whose file runs as a Script too, beside the
  names #9014 gave to JSON and text modules. The two places that look a specifier up know it.
- `src/ir/prepared-program/program-source-direct-calls.ts`: a call by name also finds a function of a Script that runs
  before the caller. The module copy of a Script calls the harness's functions so. A call that may run earlier stays
  refused.
- `src/ir/arrays/prepared-tagged-template.ts`: asks `isLiteralDynamicCodeFile` for the sources of texts, not a prefix.

Acceptance criteria: the files above pass and none is lost; no second way to name a module that shares its file.

## Result

All 22 files pass (IR path, standalone, 2026-12-25). 200 other files that import a module or run an `eval` and passed in
CI's run still pass. Of the 805
programs of `scripts/prepared-byte-identity.mts`, 804 compile to the same bytes as on main; the other one, a Script that
calls a function of a second Script, was refused before and compiles now.
