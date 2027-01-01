---
id: 10951
title: "Link JSON data modules and reject invalid imports with Node errors"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10946, 10907, 10863]
---

# Data imports in Node's own tests

## Implementation Plan

- Check seven original Node v24.24.0 test files against native Node and
  compare each prepared Wasm result before and after the change.
- Reuse the JSON initializer and typed module keys. Keep the full URL as
  the cache identity and avoid filesystem and CommonJS cache entries.
- Preserve load order for malformed data, unsupported MIME types, import
  attributes and syntax errors in dynamically imported modules. Leave
  unresolved requests unverified. Never evaluate guest code during linking.
- Add [regressions](../../tests/issue-10915-node-require-esm.test.ts) for successful and rejected
  imports in the shared ES runner and compare unaffected programs.
- Cover [file attributes](../../tests/issue-10409-node-es-modules.test.ts) and computed module
  names built with percent encoding or UTF-8 base64. Keep the actual
  runtime call and its request guard.

## Results

Native Node v24.24.0 passed all seven selected ES tests at
`5ce7963b998f5e944b6f18def1dbe23e7e2e164d`. On prepared standalone Wasm,
`test-esm-data-urls.js`, `test-esm-invalid-data-urls.js` and both
`test-esm-import-attributes-errors` variants went from failed execution
to a verified pass. All four used the same prepared Node library before
and after the change. The three other graphs retained byte-identical
linked programs, builtins and diagnostics, including the unresolved
request in the custom `module.registerHooks()` identity case.

Thirteen additional official graphs and 32 smaller controls were also
byte-identical. Median thread CPU time to resolve and link those 32
controls was 10.87 ms both ways over 51 alternating pairs of three runs.

Computed attributes, cache-dependent extra keys, custom hooks and
ambiguous nested failures still need loader support.
