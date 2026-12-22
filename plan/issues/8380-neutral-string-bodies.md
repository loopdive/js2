---
id: 8380
title: "Neutral object operations and the string bodies written in them"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: refactor
area: ir, runtime, backend
language_feature: compiler-internals
goal: ir-full-coverage
parent: 8379
loc-budget-allow:
  # 2026-12-22: +2 lines, both imports. The file's 20 repeated string-layout lookups are the way back under the ceiling;
  # four open PRs edit this file, so that clean-up waits for them.
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8380 — Neutral object operations and the string bodies written in them

First step of #8379. The runtime's string bodies (literals, flatten, UTF-8 decode, equality, compare, indexOf,
lastIndexOf, substring, startsWith/endsWith, repeat) stop naming WasmGC instructions. WasmGC output does not change.

## Implementation Plan

### Target structure

- `src/wasm/model/neutral-instructions.ts`: `ObjectOperation` (record, sequence, object, value) and `NeutralInstr`, the
  arithmetic, variable, call and control instructions plus those operations. The type leaves out GC and memory
  instructions, so the type checker keeps a body neutral. It holds only the operations this step uses.
- `src/wasm/physical/neutral-to-gc.ts`: one GC instruction for each operation. A body without neutral operations comes
  back as the same array, so unmigrated bodies keep their identity in the ledger.
- `fillFunction` and `fillGlobal` of the ledger accept both kinds and resolve. No reservation or recipe changes.
- The bodies keep their files (see #8379). Mixed bodies (trim, number parsing, JSON, exotic strings) resolve the one
  neutral part they use with `neutralToGc`.
- The frozen direct backend calls the same builders and resolves at the call site, through
  `pushNeutralFunc` (`src/codegen/func-space.ts`) where it registers a finished definition.

### Reused and removed

- Reused: every builder, `emit-idioms.ts` (its loop helpers become generic over the instruction type).
- Removed: `relocatedFlattenPreamble`, a copy of `flattenLocals`, and the direct backend's own assembly of
  `__str_equals`. It calls `buildStringEqualityDefinition`, as the Prepared path does.

### Acceptance

- `scripts/prepared-byte-identity.mts` prints the same 805 lines before and after.
- The direct backend's output is byte-identical: the 45 rows of `scripts/prove-emit-identity.mjs`, and string programs over
  `utf8Storage` and `JS2WASM_LAZY_STR_FLATTEN`, which that script does not cover.
- Code quality: no cast to reach `NeutralInstr`; none of the bodies named above imports `Instr`; no second table of
  operation names.

## Results

Measured 2026-12-22 on this branch.

- `scripts/prepared-byte-identity.mts`, 805 programs, against `main` at adcc447cba: identical. Taken before the last
  edits, which touch only the direct backend, two tests and one check script.
- `scripts/prove-emit-identity.mjs check`, direct backend, same base, final state: 45 of 45 identical.
- Test by test against `main`, in the nine related files that had failures: 29 fail on both sides. 90 failed only here, in
  `issue-3518-native-string-utf8-rope` and `issue-3518-native-utf8-window-decoder`. Both pin the source text or the GC form
  of a body, and both now compare with the resolved form.
- `scripts/verify-native-scanner-source-preservation.mjs`: the flatten-adapter projection has new input offsets and still
  yields its original output hash.
