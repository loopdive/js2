---
id: 10907
title: "Link dynamic CommonJS imports and reject mismatched JSON attributes at the call site"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10863, 10870, 10895]
---

# Dynamic imports of CommonJS and JSON

## Implementation Plan

- Compare Node v24.24.0's unchanged test-esm-dynamic-import-attribute.js
  and .mjs with the prepared runner before and after the change.
- Reuse the compiler's local import target checks and rejection source
  in scripts/node/tests/graph.mts and scripts/node/lib/es-modules.mts.
  Do not load a mismatched file. Share the existing static CommonJS
  facade and cache when importing it lazily from either caller.
- Exercise timing, error codes, cache identity, unsupported options and
  computed targets in tests/issue-10409-node-es-modules.test.ts.
  Check existing linked programs and graph time against the parent.
  Leave the pin, test inputs and verdict criteria unchanged.

## Result

Static imports, literal import expressions and bounded computed requests
share a CommonJS facade by resolved path. Only eager declarations reserve
a record before evaluation. The compiler and runner use the same format
check, error arguments and rejection function. Unknown options stay
unverified. A mismatched import does not visit the target.

Both unchanged Node v24.24.0 tests passed natively. Both failed assertions
on the parent and passed in prepared Wasm with this change, using the
same fresh compiled library. The new graph test failed on the parent.
Twenty control graphs retained identical programs and diagnostics.
Their median thread CPU per batch was 6.35 ms before and 6.32 ms after
over 31 alternating pairs. See the PR for the checks and open limits.

## Default imports of request builders

Use the module statement helpers to find relative CommonJS default imports
and their aliases. Resolve them through the same candidate analysis as a
require call. A shadowing parameter must not add another candidate.
The expression and the check against linked choices still run. The old
negative test assigned a known method directly, which now links correctly.
It now changes the method through a parameter to exercise an unknown choice
and retains the original expected failure.

The CommonJS dynamic-import .js and .mjs controls and test-esm-tla.mjs
also passed natively. The parent failed the first and could not link the
other two. All three passed with the candidate resolver. Both new WASI
and resolution tests passed. Of 138 in-scope es-module .mjs graphs,
134 were identical and four lost a dynamic import diagnostic. The
require-cache control still reports require of an ES module.
