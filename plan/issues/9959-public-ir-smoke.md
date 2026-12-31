---
id: 9959
title: "Run the public compiler with its default and explicit IR settings on both backends"
status: in-review
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: medium
feasibility: easy
task_type: ci
area: ci
goal: ci-hardening
related: [7707, 9177, 9676]
---

# Public compiler smoke test

Vitest sets `JS2WASM_DEFAULT_PATH=direct` for the older suites. The existing
default-path tests compare emitted bytes. A production-only change to the
public API can therefore miss a running example of the package default in
the changed-root selection.

## Implementation Plan

- Clear the repository override for one suite and compile a TypeScript export
  with the public `compile` function. Omit the `ir` option in one build and
  request it explicitly in the other, on WasmGC and Linear Memory.
- Check the backend, execute the wrapped export and assert the object results
  with a default argument and a supplied argument.
- Use the existing changed-root pin manifest to select this suite for changes
  to compiler options, the value bridge and the CLI. Keep the existing IR pins
  on their own triggers. Verify which tests run on source-only changes.

## Results

On 1a76c2391a6fe with Node 25.9.0 arm64 the changed-root hook ran all
four cases successfully in 42 s. Each checked the reported backend and
source function and called the wrapped export twice. As a control, the
legacy compiler compiled the same source on both targets but omitted the
IR performance report. The test catches that distinction.

All 25 hook tests and 56 secondary selector tests passed. A check of the
unchanged manifest had found one missing dependency. The existing
`prepared-node-agreement.ts` imports `node-out.ts`, so the shared trigger
list now includes it. Nine CLI selection checks confirmed that API-only
changes select this suite once, IR changes retain the 18 existing suites,
a combined change selects all 19, and an unrelated source selects none.
