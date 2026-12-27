---
id: 10105
title: "Resolve a bare require inside an ES module function at the call site"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8573, 8815, 9353]
---

## Problem

The official dynamic driver for styled-components 6.4.4 on ef1956a9 stops at
`Ut_interleaveWithNodeStream` with no call plan for `require`. The pinned ES
module reads `require("stream")` inside that method. Importing the same file
in Node 25.9.0 works. Calling the method seals the sheet, then raises
`ReferenceError: require is not defined`.

TypeScript gives an unbound JavaScript `require` call a synthetic symbol
without declarations. The global binding check treats that symbol as a
binding and prevents the usual global lookup. Removing the check for every
call would also change the refusal of an unlinked top-level import in
the declared-require regression suite.

## Implementation Plan

- In `src/ir/realm/builtin-global-binding.ts`, separate the check for a
  symbol without declarations from the check of source declarations.
  Recognize the synthetic symbol inside ES module functions only. Keep the
  existing module-level refusal, lexical bindings and CommonJS loader.
- Reuse the global lookup and ReferenceError paths. Let execution decide
  when a method, callback or immediately invoked function reads the name.
  Add no package check, synthetic loader or host import.
- Compare against Node in `tests/issue-10105-esm-require.test.ts` for the
  missing name, side effects, local shadowing, `typeof` and changes through
  `globalThis`. Exercise a real CommonJS graph and the prior top-level guard.
- Validate the original package entry and both unchanged performance drivers.
  Record warm checksums separately from the cold bundler result.

## Verification

On 2026-12-27 with Node 25.9.0, BINARYEN_CORES=1 and 3,200 MiB of old
space, the new tests went from 2/4 on ef1956a9 to 4/4. The three suites
for this change, declared require and own process globals passed 20/21.
The existing import-only assertion at line 98 of
`tests/issue-8573-prepared-declared-require.test.ts` failed identically on
ef1956a9 (`exports.run is not a function`). The top-level unlinked
`require` case still passes.

The original entry probe for `dist/styled-components.esm.js` emitted
valid Wasm on both revisions. The warning about the missing call plan
disappeared. The same 19 export notices remained, filtered by the
standard entry harness. Size went from 4,562,057 to 4,569,581 bytes.

Both standard npm workers completed two warmups and nine paired rounds
at O4. The first dynamic checksums matched at 41 and the static ones at
12. Node and Wasm batches matched throughout. The median paired speed
was 0.186× Node with runtime input and 1.887× with static input. This
operation checks the type of `css` and adds the input length. The
static module was 201 bytes after optimization. The cold comparison
remains unavailable because esbuild tries to bundle `stream` when
linking the ES module. Both warm results reached the dashboard renderer.

Separate checks on the same package graph exercised the tagged template
`css` with two runtime colors. Both complete outputs matched Node
(`color: red;` and `color: blue;`). Calling `interleaveWithNodeStream`
on fresh sheets twice matched native Node ESM, including the seal and
the ReferenceError message. Node with the tsx loader treats this
typeless .js file differently and reports "Unsupported stream type"
for that call. The regular workers never call the stream method.
