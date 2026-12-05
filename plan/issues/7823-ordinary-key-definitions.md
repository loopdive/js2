---
id: 7823
title: "One definition of the ordinary key bodies for the lookup fill and the mixed object access auditor"
status: done
created: 2026-12-05
updated: 2026-12-05
completed: 2026-12-05
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 3518
related: [7820, 7463, 7378]
---

# The mixed object access auditor rejects every genuine find-own fill

## Problem

`fillNativeObjectLookupResources` (`src/backend/wasmgc/resources/native-object-access.ts`) fills the ordinary key
hash, key-equality and find-own bodies. `canonicalDependencies` in `native-mixed-object-access.ts` rebuilt its own copy
of the same three definitions to audit a completed lookup. 2910a443b ("reuse cached hashes in prepared own lookup")
gave the producer's find-own `slotHintStringTypeIdx` (and the read encoding's tombstone); the auditor's copy kept the
old arguments, so it rejected every genuine fill: "noncanonical executable dependency mixed:keys:find-own".

`tests/issue-3518-native-mixed-object-access.test.ts` is red on main at an earlier layer (a missing realm literal,
fixed by #7820); with #7820 its structural-owner rows stop here.

## Implementation Plan

- `native-object-access.ts`: `ordinaryObjectKeyDefinitions(dependencies, pack)` builds the three bodies; the fill
  calls it.
- `native-mixed-object-access.ts`: the auditor calls it too; its copy and three imports go.
- No new module; the fill's bodies are the same and the auditor has no production caller, so prepared bytes and the
  gc byte-diff are identical.
- Test: the post-fill mutation row is stale since #7378 (the ledger audits a completed layout at phase close): the
  owner's structural re-check rejects the mutation first, and the seal again.

Acceptance: one definition of the ordinary key bodies; the structural-owner rows pass; bytes identical.

- Test: the two coordinate suites stop in `beforeAll` at "WasmGcEmitter: string.const runtime is unavailable": the
  fixture (`tests/helpers/native-mixed-object-access.ts`) fills source bodies through `fillPreparedPrimaryUnit` with
  no string runtime, the limit #7463 names. Lead decision (2026-12-05): pin both, "(pinned until #7463)". Each suite's
  pin row asserts the exact error; its other rows skip while the pin holds; #7463's text lists this third fixture.
