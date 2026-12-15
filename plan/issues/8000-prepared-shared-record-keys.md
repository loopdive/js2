---
id: 8000
title: "Share immutable field layouts across compact Prepared records"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: m
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7983, 7987, 7995, 7997, 7999]
assignee: "ttraenkler/codex"
---

# Store each compact key sequence once

## Evidence

On 2026-12-15 the Prepared record representation on main 73d584f1f2a73 still reserved nine key references and nine independent values per selected instance. The earlier [compact record experiment](https://github.com/loopdive/js2/pull/8058) found that sharing the keys alone reduced retained memory per Acorn tree from 8,823,821 to 6,745,869 bytes on a broader allocation strategy. That measurement needs a fresh control for the current site selector.

An independent capture from d7882032eafc reproduced raw SHA-256 `c688fcfde01c194962541baa377194900830a3f8f56132aaf1c43260bd76055e` before probing. With a bounded transition table, the second unmodified self-parse had 69,508 transitions to existing layouts and 39,720 grouped initializer hits. No new layout, materialization or saturated lookup was observed during that parse. The uninstrumented experimental raw and O4 artifacts passed 23 exact AST cases and both public APIs. This measures the opportunity. The production compiler must handle changing shapes, arbitrary key spellings and misses.

## Implementation Plan

1. In `src/backend/wasmgc/program/compact-record-storage.ts`, replace nine repeated key fields with one private reference to an immutable ordered key sequence. Keep the nine independent value slots on each object. Read both the current keys and values during materialization, release obsolete references and leave the existing ownership, sequence and map rules intact. Preserve the allocation selector.
2. In `src/backend/wasmgc/program/compact-record-shapes.ts` build a bounded per-instance table of transitions from a parent row and a validated literal. Check both identities on every hit. No object values, user strings or prototype facts belong in the table. On a collision, exhausted budget or unrecognized key, resume ordinary storage before any visible write. Reuse the WasmGC instruction and type builders. Keep lookup separate from property semantics and avoid a second record representation.
3. In `src/backend/wasmgc/program/compact-records.ts` and `src/backend/wasmgc/program/compact-record-access.ts` reuse the existing per-read, per-append and grouped prototype guards. Prepare the complete row before changing any value. Share the grouped initializer logic, keep distinct literal order and retain the original generic continuation. Existing consumers of literal globals and module fields must still select. The representation must support subsequent checked direct access by a common field ordinal.
4. Check positive sharing and negative controls in `tests/issue-8000-prepared-shared-record-keys.test.ts`. Compare actual emitted behavior against native JS across different orders, different values on one layout, dynamic equal keys, hash collisions, exhausted capacity, reentrant accessors, exceptions, reflection, enumeration and alias mutations. Require scoped test262 parity across editions, byte-identical host samples and a fresh independent review.
5. On the same source baseline compare the unmodified complete Acorn 8.16.0 self-parse with and without sharing, with a duplicate control, historical direct Wasm and native V8. Measure allocation and retained trees independently from warm wall and thread CPU. Report compiler, optimizer, harness, module, init, first parse and bytes separately. Check all 23 ASTs, both APIs and both complete token streams. Evaluate memory savings independently from speed, without claiming a speed-up inside control noise.
