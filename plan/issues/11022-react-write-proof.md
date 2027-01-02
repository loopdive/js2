---
id: 11022
title: "Test a whole-program proof for ordinary literal-key updates"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex-react
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: investigation
area: performance
goal: performance
related: [11018]
---

## Problem

The [React trace](https://github.com/loopdive/js2/pull/8775#issuecomment-8289670908)
found three same-receiver assignments that accounted for 20,037 of 46,600
ordinary value updates per render. Frequency alone cannot prove a safe shortcut.
The first two writes precede calls and the third follows them.

## Requirements

- Trace the literal-key Set route through `src/backend/wasmgc/program` at
  6fe3b0ba91. Identify exactly which receiver, key, storage, mutability and
  effect facts survive at the decision point, with code references.
- Use small programs to test whether a static proof can cover two consecutive
  own writes. Include two alternative spellings and negative cases for mutation
  during an intervening call, descriptors, proxies and inherited setters.
- Check whether a shared lookup or direct slot is already available. If a
  fact is missing, show where it disappears and propose the smallest general
  way to preserve it. Do not equate an observed hit with a compile-time proof.
- No compiler change in this investigation. Retain all general and specialized
  paths. Outline a falsifiable follow-up with React, Zod, guarded programs,
  total lookup counts, byte size and output parity. Independent review required.

## Plan

Inspect the existing proof and emitted code, run controls in isolated scratch
space and report evidence here. No benchmark-specific rule or new runtime path.

## Result at 6fe3b0ba91

The first two writes can share an existing **guarded** operation. The compiler
can establish the order, same receiver and available values. It cannot infer
two live writable slots from these facts. The third write follows a property
read and two calls, so it needs a fresh check.

### Where the pair disappears

I logged entry to `ordinary(run)` in `src/ir/program/dynamic-member-runs.ts:131`
with a local Node loader. In the production bundle at lines 4485–6,
`<module-init>__closure_106__closure_256` has dynamic parameters 1–4 and
grouping enabled. The relevant instructions, in order, are

```text
34 = string.const "node"        35 = box 34
36 = slot.read
dyn.member_set recv=2 key=35 value=36
37 = string.const "childIndex"  38 = box 37
dyn.member_set recv=2 key=38 value=4
```

Both results are unused. The later assignment to `node` puts this parameter
in a slot from entry (`src/ir/from-ast.ts:812–853`). Its current value 36
is already available before the first Set. The parameter list at
`dynamic-member-runs.ts:115` excludes this snapshot, so
`dynamic-own-data-groups.ts:186–231,268` rejects it at
`!parameters.has(first.value)`. The first loss of parameter identity is
intentional. The opportunity is missed when the selector requires that
identity for an already evaluated value.

The same selector accepts two distinct eligible literal keys on the same
dynamic receiver parameter when both values are dynamic parameters. Only the
second key literal and box move. Its `js.object.try-replace-data-pair` shares
the receiver and table checks. Each key still needs its own bucket.
`src/runtime/wasmgc/values/ordinary-data-groups.ts:143–245` requires a ready
realm, ordinary unmarked receiver, nonempty table, exact hashed key identity
at each home bucket, two writable live data entries and a non-null previous
first value. It checks both before storing. A null result replays the original
writes in order, including any setter, failure or throw.

### What reaches the program backend

- Separate literal Sets go through `src/ir/program/dynamic-member-writes.ts:50–70`
  and `dynamic-member-access.ts:785–829` with receiver dispatch and strict
  throw or sloppy ignore. `dynamic-index-operations.ts:131–134` passes the
  object as both target and receiver. The computed-key probe at line 979 is a different route.
- In `src/backend/wasmgc/program`, `operand-start.ts:55–67` proves target and
  receiver use the same local within one Set and checks for writes to that
  local during value evaluation, including nested code. Calls can still change
  descriptors through aliases. There is no cross-Set stability proof.
- `wide-records.ts:217–227,265–299` and `wide-record-places.ts:211–279` save
  a place per eligible literal global. `wide-record-key-writes.ts:41–78,109–156`
  excludes length and digit-leading names, tries a guarded transition or
  cached row, then falls back through wide search, array or ordinary handling.
  A place identifies a key and caches predictions. It guarantees neither a
  layout nor a writable entry. In the emitted closure, all three writes test
  for a proxy and pass local 2 via `__shared_arm_5876` to `__write_wide_key`
  on the object arm, with key globals 502, 875 and 232 respectively.
- Direct slots already exist for guarded compact pairs
  (`compact-record-pair-writes.ts:49–90`) and non-vacant fields of wide
  records (`wide-record-fixed-fields.ts:44–96`). The fresh-record fill in
  `wide-record-runs.ts:33–36` starts at three writes. None supplies a
  permanent slot for updates on a materialized ordinary table.

### Reproduction and controls

The [fixture](../../benchmarks/wasmgc-write-pairs.json) records source,
stdout, grouping by source function, hashes and both counter runs. Write
each source to its own JS file. Use the [11018 tools](https://github.com/loopdive/js2/tree/f6da0b1637856bbffde3361d46bec7a246b92b40/benchmarks/npm-programs)
with Node 24.24.0, `node --stack-size=3000 --import tsx build.mts case.js standalone case.wasm names`
(WASI, IR, O3), then `run.cjs`, `nolocals.mjs` and `wasm-dis --all-features`.
The nine small binaries matched byte-for-byte with and without IR logging.
Node and Wasm stdout matched in every case.

- `pair` and `pairAlias` (quoted key, const alias and comma expression) emitted
  a guarded pair. Inspect the two bucket tests followed by two stores and
  ordered fallback in `$put`. The helper name can disappear at O3. Assigning
  to the first value parameter **after** the writes in both slot variants
  resulted in two separate Sets. All four preserved the setter's observation
  of the first write and the exception.
- Four numeric-only callers emitted two Sets regardless of spelling. Only the
  receiver is dynamic. Boxing the second value interrupts the required sequence.
- In the strict script, a call replacing the second property with a setter
  separated the writes. The shared `put` remained grouped and preserved the
  first write before a read-only failure, both proxy traps, an inherited
  setter and the exception when the first setter made the second key read-only.

### Coverage and decision

For the 11018 bundle I inserted read-only table checks before the first Set
in a scratch WAT copy. Check realm global 1 equals 2, receiver type 5 excluding
743, zero flags, nonempty table in field 1. For globals 502 and 875 index
the table by hash field 3 masked with length minus one. Require entry field 0
identical to the key and flags field 2 masked with 137 equal to 1. Finally
test entry field 1 of the first key for non-null. No lookup helper runs or
materializes a table in this probe. Reassemble with `wasm-as --all-features --disable-compact-imports --disable-custom-descriptors`.

Two fresh Node 25.9.0 processes gave identical deltas between clock reads
four and five. Both buckets passed for 1,001,850 of 1,001,850 pairs per 150
warm renders. The previous value test passed 851,700 times. Both phases
returned `74296 941156711`, as in the original Wasm. That gives **5,678
candidate pairs per render** and 1,001 null misses on this input. These
counts measure eligibility only. They do not predict elapsed time.

A second counter compared key field 4 (the hint tried first by
`__ordinary_object_findOwn`) with field 3 under the same mask. All 2,003,700
hints matched the home bucket in each of two warm runs. With unchanged
layout and access order the pair would still probe both buckets on success.
The 1,001 null misses would repeat both lookups, an estimated 2,002 extra
bucket reads per render. Fewer helper calls could hide more total work.

Trial the smallest change in `src/ir/program/dynamic-own-data-groups.ts`.
Use the already available first value, as the read/replace matcher does,
without reloading its slot. Keep the receiver, second parameter, adjacency,
key and unused-result restrictions. Reuse the existing guard, null sentinel
and ordered fallback. Keep every current path. Compare against baseline and
forced misses on the above controls, React, Zod and the guarded program suite.
Count total probes including both bucket reads, collision walks and fallback
lookups per workload. Compare uninstrumented bytes, compile cost, paired
warm times and exact output including throws and checksums. Reject the
trial if total lookup work fails to fall on React, bytes grow, any workload
slows or any behavior changes. Review all newly matched sites independently
before merging.

## Independent review

The Codex lead checked the nine sources, output parity and byte comparisons,
the React hashes, IR traces and both eligibility runs. The general rule
belongs in the existing selector and needs no application-specific test in
the compiler. No compiler path changed.
