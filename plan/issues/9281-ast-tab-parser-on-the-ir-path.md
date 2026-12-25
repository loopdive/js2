---
id: 9281
title: "Playground: the AST tab's parser, compiled on the IR path"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: website, tests
goal: ir-full-coverage
sprint: current
related: [5337, 8057, 9261]
---

# #9281 — the AST tab loads again

## Problem

The AST tab parses with Acorn compiled by js2. Its committed file was built for the JavaScript host, which left main
with #8057, so the runtime refuses it: "unsupported target profile 'gc'". The build script could not make a new one.

## Implementation Plan

- `scripts/build-acorn-wasm.mjs` compiles with `ir: true` for `standalone` and parses one program before it writes.
- The module has no imports, so `acorn.manifest.json` goes, and `website/playground/ast-explorer.ts` only instantiates
  and wraps. The checks of the host boundary (#5337) go with the boundary.
- `tests/playground-acorn-artifact.test.ts` compares the whole tree with Acorn's own, positions and booleans included.

## Result

Loads in Chromium: 1,556 nodes of the calendar example in 0.14 s. `scripts/jsc-acorn-smoke.mjs` passes on Safari's
JavaScript engine (WebKitGTK 2.52). A SyntaxError arrives with its message and position. The download is about 400 KB
as gzip. The file is bigger than before (1.7 MB, was 0.37 MB), because it brings its own strings, maps and regular
expressions.

`tests/issue-5337-exported-function-identity.test.ts` loses its case with the old file: no build makes such a module
any more. The rules it checked stay covered by the other cases.
