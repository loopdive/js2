---
id: 9504
title: "Import Python files into TypeScript, in one Wasm module"
status: in-progress
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9497, 8980]
import-cycles-allow:
  - frontend->ir: 45 # 2026-12-25 (#9504): the import joins the lowered sources of the IR path; nothing in src/ir imports src/frontend/python, so no cycle of files grows
---

# Import Python files into TypeScript, in one Wasm module

## Problem

Python programs ([#9491](./9491-python-frontend-poc.md), [#9497](./9497-python-classes.md)) and JavaScript programs take
the same path from the IR on, but a program is in one of the two languages. The project lead asked for
`import { mean } from "./stats.py"` in TypeScript, with both languages in one module.

## Implementation Plan

**Measured first (2026-12-25, main 131bea67).** The IR path takes the types from TypeScript before it builds IR
(`src/ir-option/javascript-program.ts`), so every parameter and result of a JavaScript function is one `externref`
carrier. A function whose body comes from elsewhere therefore needs no analysis of its types.

**Structure.** A Python file `stats.py` becomes two things:

1. A TypeScript module `stats.py.ts`, generated from the types of the Python file. It has the exports, checks what
   JavaScript passes, copies lists, and wraps instances in a class. TypeScript's checker, module resolution, start order
   and exports need no change, because they see an ordinary module. What only Python can do, it asks of functions without
   a meaning in JavaScript, the *entries*.
2. IR. Once the JavaScript sources are lowered, and before anything looks at the whole program, the entries get their
   bodies, and the Python functions join the program as units derived from the start of `stats.py.ts`.

| File | What |
| --- | --- |
| `src/frontend/python/code.ts` | out of `program.ts`: places and translates functions; the caller says which units they are |
| `src/frontend/python/program.ts` | a Python program alone, as before |
| `src/frontend/python/imported/` | the import: `entries.ts`, `facade.ts` (TypeScript text), `join.ts` (IR) |
| `src/compiler/python-modules.ts` | the Python files among the files of a program |
| `src/ir/prepared-program/program-preparation.ts` | one optional step, `joinSources`, after the sources are lowered |

**Rules at the border.** A value has the declared Python type or the call throws a `TypeError`. Lists are copied in both
directions. An instance stays the same object: its wrapper is kept in the struct. A Python exception arrives as an
`Error` with Python's name and text.

**Acceptance.** Both backends; numbers, strings, truth values, lists, instances, None, defaults, exceptions, output in
order; JavaScript programs byte-identical; Python programs alone unchanged; no Python code loaded for a program without
a `.py` file; an adversarial review.
