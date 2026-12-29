---
id: 10406
title: "Defer unsupported CommonJS calls in cold benchmark scripts"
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
related: [9094, 9435, 10114, 10237]
files:
  - benchmarks/cold/script.mjs
  - tests/issue-10406-cold-unsupported-calls.test.ts
---

## Problem

The local dynamic TypeScript 5.9.3 report on 2026-12-28 (revision
`d21992560e`, `ts3.json`) measured the warm `transpileModule` operation.
The cold JavaScript bundle failed on two imports of
`js2-unsupported:require of a computed name`, one in TypeScript and one in
source-map-support. The CommonJS loader emits this marker inside a
function for an operation that can fail if called. esbuild tries to
resolve it as a module before running the benchmark.

## Implementation Plan

- In `benchmarks/cold/script.mjs`, adapt only generated CommonJS abort
  helpers in the in-memory loader. Identify the top-level function and its
  single return in the syntax tree and decode the reserved import with
  `unsupportedUse`. Preserve the source graph and all declared edges.
- Make the helper throw a synchronous error naming the operation when
  reached. Leaving the import external would return a Promise. Keep the
  clock, workloads and result comparison unchanged.
- Capture the realm's Error constructor before any package executes.
  The first draft looked up `Error` inside the helper, where eager modules
  could shadow it. Match the reason and source position of the standalone
  compiler's `unsupportedCode: "throw"` mode.
- Share the existing lazy TypeScript parser with `splitsRequire`. Leave
  ordinary inputs on the unmodified path and keep TypeScript imports out
  of plain Node cold process startup.
- Exercise an actual loader rewrite in
  `tests/issue-10406-cold-unsupported-calls.test.ts`. Check uncalled and
  called helpers, argument effects, real and missing edges and lookalikes.
  Run the free-require and JSON-loader controls alongside the new tests.

## Implementation Summary

The cold loader replaces the return statement of a generated abort helper
with a synchronous throw that names the unsupported operation. It checks
the name against the decoded operation, including the suffix added for a
name collision. Existing relative files and explicit resolutions take
precedence, including a broken mapping that esbuild must report. The
resolver and the marker check share the relative path calculation.
Only files containing the helper prefix need the new syntax check.

An esbuild injection captures the original Error constructor before
the first dependency runs. Its name avoids the program entry, file names
and identifiers in the source, including both Unicode escape forms.
Programs without the helper prefix skip this search and the injection.

## Verification

On 2026-12-28 the eager and lazy CommonJS tests both failed to bundle on
`2a1a1782f`. Each reported the computed request and `__filename` as
missing files. The changed script passed all 27 tests under Node 25.9.0
with one worker. These comprised 15 tests for generated calls, nine for
free `require` in ES modules and three for JSON loaders. They exercise
successful calls to a linked dependency and synchronous errors on the
unsupported branches, including a catch inside the bundled script.

An eager module shadowed `Error` and `globalThis` after a dependency
replaced the global constructor. The first implementation invoked the
module's constructor once. The corrected script called neither replacement
and threw an instance of the original Error in all three spelling tests.
The missing entry test now reports the absent file even when its name
matches the injection's first choice.

A separate standalone `compileMulti` control caught the generated
computed request and checked the whole message in Wasm. It matched
`Not supported by js2: require of a computed name (entry.js:2:3)`.
The eager regression has one extra dependency import and checks the
corresponding return statement at line 3, column 3.

TypeScript 7, Biome, Prettier and `node --check` passed. Plain Node loaded
`benchmarks/cold/script.mjs` with type stripping disabled.

## TypeScript replay

On Node 25.9.0 arm64 the same TypeScript 5.9.3 runtime-dynamic driver
at `d21992560e97` ran with the revised script in place. The diagnostic
reused the O0 module from the initial oversized-frame experiment
(SHA-256 `fbd6f945737767c94912c44e4157539f4cd865285675f96f4ad6d84590c9e19e`).
The warm result agreed with Node on length 47. All nine cold pairs
returned matching numbers. Median time to the first result in a fresh
process was 269 ms for the JavaScript bundle and 1,123 ms for Wasm under
shared load. The original bundle had failed before the first call.

This verifies the harness on the actual module. It checks lengths only.
It does not establish text equality, the static driver or a published
performance value. The replay used `--reuse-standalone-binary` and
`--no-write` and left the aggregate report untouched.
