---
id: 10956
title: "Run synchronous module hooks inside prepared Node programs"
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
related: [10762, 10951, 10946]
---

# Synchronous module customization in Node's own tests

## Implementation Plan

- Compare native Node v24.24.0 and prepared standalone Wasm on the original
  ES tests for hook resolution, text loads and import attribute identity.
- Reuse the pinned Node hook chain and metadata resolver in the guest.
  Keep registration, ordering, validation and deregistration in Node's code.
- Resolve and load only prepared dependencies. Never call guest hooks at
  build time. Keep unsupported decisions visible as unverified.
- Add [regressions](../../tests/issue-10956-node-module-hooks.test.ts) covering the guest loader,
  including unsupported operations and controls without hooks.

## Results

The baseline is `11dd7e6a39fc795ce819b80b410adfb7e97235e5`. The comparison
uses Node v24.24.0 at `5ce7963b998f5e944b6f18def1dbe23e7e2e164d`.
The original files below all passed natively and on prepared standalone
Wasm with no unverified observations. All three failed on the baseline.

| File under test/es-module | Baseline |
| --- | --- |
| test-esm-import-meta-resolve-hooks.mjs | registerHooks missing at runtime |
| test-esm-loader-text-format.mjs | text dependencies missing |
| test-esm-import-attributes-identity.mjs | no target for the untyped namespace export |

The compiler links the original hook chain and extracts Node's metadata
resolver from the same checkout. The guest checks the resolved URL, type,
format and loaded source before using a prepared import. The linker gives
different types separate module identities while preserving the original
specifier for callbacks. The graph builder never executes user hooks.

The six other files in the nine-file comparison passed on both versions.
Two extra programs caught a missing operation (CommonJS under active hooks
and changed module source). Neither was counted as passing. A third program
verified chain order, deregistration and the optional parent URL in Wasm.

The same 19 control files produced byte-identical programs, builtin lists,
source inventories and diagnostics. On 32 smaller controls the median
thread CPU time for graph construction and linking was 9.39 ms before and
8.57 ms after (51 alternating pairs of three runs after warmup).
These timings exclude compilation and guest execution.

## Limits

A hook cannot introduce arbitrary new code into an already compiled
program. Unplanned targets, changed sources and active hooks on CommonJS
loads remain visible as missing operations. The tests cover the prepared
Node runner. No full Node suite or Test262 run.
