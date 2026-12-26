---
id: 9505
title: "A page that shows the module sandbox, with separate and with merged modules"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
language_feature: modules
goal: npm-library-support
depends_on: [9078, 9190, 9262, 9424]
---

# #9505: `/demos/module-sandbox/`

js2 can keep the files of a program apart (#9056, #9078) and guard what they share (#9190, #9262), but nothing shows it.
The page runs one program, an app with a package that it does not trust, in four builds: the JavaScript itself, one Wasm
module for each file, one module with a memory for each file, and one module with one memory. Six attacks run in the
visitor's browser, those that succeed included. A table has the size and the cold and warm time of each build.

## Implementation Plan

- `src/isolate/index.ts`: `compileIsolated` also returns `parts`, the boxes before they are joined, in the order in which a
  host instantiates them, each with the list of what it may be given. The list comes from the sources, because the code
  of a box can be hostile. Each box that others call gets a bridge of its own; one for all could start neither before nor
  behind them. No second linker and no second bridge.
- `scripts/module-sandbox/`: compiles, checks and measures; the results are committed, as for `/packages/` (#9462).
- `website/public/shared/`: the styles and helpers that `/packages/` had for itself, and the parts of a page under
  `/demos/`, with syntax highlighting (`highlight.js`: JavaScript, TypeScript, Python, WebAssembly text). The page on
  Python modules uses them too.

Acceptance criteria:

- [x] Every figure and verdict on the page comes from a run.
- [x] The build fails if the package's loop still calls an accessor.
- [x] `/packages/` looks as before.

## Result

Node 22.24, median of nine fresh processes, 2026-12-25, a sum over 1,000 payments with about 2,000 calls of accessors:

| Build | gzip | Cold | Warm |
| --- | --- | --- | --- |
| JavaScript | 1.6 kB | 1.66 ms | 1.7 µs |
| Separate modules | 149 kB | 27.6 ms | 2,990 µs |
| One module, boxes | 148 kB | 23.6 ms | 3,030 µs |
| One module, merged | 69 kB | 1.38 ms | 1.96 µs |

## Not done

- A getter of a class (`get total()`) was not inlined: about 36 ns a read, against 0.6 ns for an accessor function that
  returns a number. It is since #9512 (#9650).
- A call between boxes costs about 1.5 µs, nearly all of it the message.
- Without `guardKeys`, a computed store through `__proto__` in a program that does not otherwise use `Object.prototype`
  stops with "it may name a built-in member the realm did not hold".
