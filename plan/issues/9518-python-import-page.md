---
id: 9518
title: "A page that shows a TypeScript program with a Python file in the same module"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
language_feature: python
goal: ir-full-coverage
depends_on: [9504]
---

# `/demos/python-import/`

TypeScript can import Python files ([#9504](./9504-python-import.md)), but nothing on the website shows it. The page has a
program whose statistics are in Python. Visitors run it on their own numbers, see Python's errors arrive in TypeScript,
and compare size and speed with JavaScript and with Pyodide, which is CPython in WebAssembly.

## Implementation Plan

- `scripts/python-import/`: compiles and measures; the results are committed, as for `/demos/module-sandbox/` (#9505).
- `scripts/lib/demo-figures.mts`, `website/public/shared/`: what this page shares with the module sandbox (#9505, a pull
  request of its own) and with `/packages/`: sizes, times, the text of a compiled function, the table of figures, the
  buttons, the colours and the common styles. The styles and `element` move there from `/packages/`.

Acceptance criteria:

- [x] Every figure on the page comes from a run.
- [x] `/packages/` looks and works as before.
- [x] A test runs the committed modules: `tests/issue-9518-python-import-page.test.ts`.

## Result

Node 22.24, median of nine fresh processes, 2026-12-25. One round summarizes and smooths 1,000 readings:

| Build | gzip | Cold | Warm |
| --- | --- | --- | --- |
| JavaScript | 1 kB | 0.99 ms | 5.73 µs |
| js2, TypeScript alone | 55 kB | 5.57 ms | 89.1 µs |
| js2, TypeScript and Python | 45 kB | 3.63 ms | 69.1 µs |
| The same on linear memory | 63 kB | 3.03 ms | 70 µs |
| js2, list kept in Python | 26 kB | 1.53 ms | 7.32 µs |
| Pyodide, list kept in Python | 6,391 kB | 1,470 ms | 256 µs |

Copying lists costs about 60 µs of the 69. A list that both languages can use without a copy is the next step for speed.
