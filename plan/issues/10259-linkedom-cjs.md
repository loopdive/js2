---
id: 10259
title: "Run LinkeDOM's two private CommonJS unit files with the published package"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
assignee: ttraenkler/codex
priority: high
reasoning_effort: medium
feasibility: medium
task_type: implementation
area: benchmarks
goal: npm-library-support
sprint: current
---

## Implementation Plan

- In tests/dogfood/linkedom-upstream-suite.mjs compile classes.js and
  document.js as a second upstream program. Use the actual CommonJS main,
  MIME symbol and DocumentFragment constructor from the same package.
- Install production dependencies in a disposable directory using the
  matching upstream lock and no lifecycle scripts. Keep the published
  tarball, upstream test bodies and existing 39 worker cases intact.
- Add native controls in tests/issue-10259-linkedom-cjs.test.ts. Compare
  both cases on Node and standalone Wasm with the shared test protocol.

## Native verification

Node 25.9.0 passed both files with the published CommonJS build and the
19 production dependencies from the upstream 0.18.15 lock. Forcing each
last assertion to fail in a separate native control exposed assertion 68
in classes.js and assertion 34 in document.js. Require the exact counts
on both runtimes. Reject an unexpected private binding or a changed lock.

## Combined verification

All 41 unique files passed on Node and standalone Wasm with this adapter.
The 39 worker cases and two CommonJS cases produced two validated modules
and left no deferred or unmeasured files. The tested base c747842ad7fad7
has the same tree as the merged predecessor 29a22d90e5cb03. All five
focused LinkeDOM regression tests passed.
