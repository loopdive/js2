---
id: 10237
title: "Bundle resolved JSON loaders as JavaScript in cold benchmarks"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
sprint: current
related: [9435, 10114]
---

## Problem

On 4b3deb2f96 both cold ESLint 10.0.3 drivers fail to bundle. Each graph
has 472 files including six JSON dependencies. The CommonJS graph has
already turned those six into lazy JavaScript loaders. The cold script
passes them to esbuild as JSON because the keys keep their original names.
Both warm drivers return the expected checksum of 1.

## Implementation Plan

- In `scripts/lib/resolved-program.mjs`, record the JSON keys that came
  from `resolveCjsLoaderGraph` before joining any other files.
- In `benchmarks/cold/script.mjs`, give only those JSON keys the JavaScript
  loader. Keep raw JSON parsing and existing lookup and clock rules.
- Exercise a real loader graph, shared values, deferred parse errors and
  raw JSON in tests. Check the original static and dynamic ESLint drivers
  in fresh JavaScript processes against the pinned native package.

## Verification

With Node 25.9.0, `setupEslint` checked the installed package against
the pinned tarball. Both programs built by `resolvedDriverProgram` with
the original ESLint performance spec bundled successfully. Two fresh
`benchmarks/cold/child.mjs` processes per lane returned 1 for the first
call with arguments `[1]` and `[1, 4381]`, respectively. Each result agrees
with the native `Linter.verify` operation. This checks the JavaScript side
only. No new Wasm timings were measured.

The tests in `tests/issue-10237-cold-json-loaders.test.ts` use the npm
driver, share a JSON object across ESM and CommonJS and check both raw
and deferred parse failures. The nine cold ES module controls also pass.
