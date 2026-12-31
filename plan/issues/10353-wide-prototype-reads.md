---
id: 10353
title: Read inherited data properties from a wide record's first prototype table
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [9496, 9683, 10293]
---

## Problem

The literal key reader searches the shape and calls the general Get on
the prototype when the receiver lacks the key. The 2026-12-28 local
profiles of the dynamic npm drivers from the earlier work show two such
calls per MagicString operation and one per Three vector length. This
is a candidate for specialization. Measure against fresh builds of main
`ea111ca3a8317f` before drawing conclusions.

## Implementation Plan

- In `src/backend/wasmgc/program/wide-record-access.ts`, keep the shape
  lookup and its uncertain exit in one place. Only a proven absence can
  proceed to the current prototype.
- In `src/backend/wasmgc/program/wide-record-key-reads.ts` and
  `src/backend/wasmgc/program/wide-record-tables.ts`, reuse the ordinary
  table locals, literal identity probe and live data check. Avoid a
  second implementation of collision probing and descriptor handling.
  Keep a single generic Get on the current prototype with the original
  receiver for all failed prototype probes. Do not retain values or
  introduce fields, package-specific rules or assumptions about writes.
- Compare real Prepared standalone executions with Node in
  `tests/issue-10353-wide-prototype-reads.test.ts`. Check method changes,
  deletion, shadowing, prototype changes, computed names, accessors and
  proxies. Check emitted code and require positive execution evidence.
- Measure the original dynamic npm workload at O4 alongside native Node.
  Report paired time, correct checksums and module size separately. Keep
  the change only with a measured benefit and no material regression.

## Results

The literal reader saves the current prototype in its existing table
owner local. A shared table load rejects missing maps. The runtime's
`guardOrdinaryObject` and `liveField` check the object, the hinted slot,
exact key identity and live data flags. A hit reads the current value,
including null. An accessor, deleted key, stale hint or unavailable
table falls through to the original Get with the saved prototype and
the receiver. An ambiguous own-key search still goes to Get on the
receiver. The ordinary reader and the general, nonliteral Get retain
their existing behavior.

The new Node differential test also counts calls on a diagnostic copy.
With main it observes 117 generic Gets for the 100 repeated calls and
the additional controls. The optimized version executes at least 100
literal reads and fewer than 100 generic Gets. The control with a proxy
checks the trap count and receiver separately, since adding a proxy to
the main program disabled wide records in the emitted code.

### Dynamic npm measurements

Local Node 25.9.0 on ARM64, 2026-12-28. Standalone Prepared WasmGC O4,
main `ea111ca3a8317f` versus this change, using the original operations
in `scripts/generate-npm-compat-report.mjs` with `--perf-only --no-write
--lane standalone-dynamic --inspect-binary`. The timing runs use the
unmodified modules. Separate diagnostic copies omit the branch hint
metadata before adding entry counters.

For each process, instantiate the modules once, check both against
native Node with different seeds and lengths, then run all six orders
of base, candidate and Node. Use seed 4381 + group index, 36 warmup
groups and 1,440 measured groups. Compare every batch checksum with
Node. Times below are pooled warm medians in ns/op. Percentage changes
are medians of paired time ratios. The machine was under concurrent
load, so the absolute times are specific to these runs.

MagicString 1.5.3, `append(";").toString().length`, 3/3 input cases and
28/28 seed and batch combinations agreed. Across four processes and
3,000 operations per batch, main took 345.46 ns, the candidate 334.34 ns
and Node 2.65 ns. The paired change was −2.39% (3,053/5,760 faster).
One process reversed direction. Main thread CPU time fell by a paired
3.05%. The operation observes only the length of the edited string.

The O4 modules grew from 410,491 to 410,695 bytes (SHA-256 prefixes
`bb3697e6c24f` and `86e4d3f1697e`). Each of the six warm single-operation
checks lost two general Get calls, with all other entry counts unchanged.
A separate version probing the whole collision chain grew by 226 bytes
and had an inconclusive wall-time effect. The shared slot check is smaller
and also avoids both calls.

Three 0.185.1, `new Vector3(Number(input), 2, 3).length()`, 7/7 input
cases and 44/44 seed and batch combinations agreed. Across four processes
and 12,000 operations per batch, main took 113.23 ns, the candidate
106.76 ns and Node 6.01 ns. The paired change was −4.17% (3,565/5,760
faster). All four processes favored the candidate. Main thread CPU time
fell by a paired 4.07%. The O4 modules grew from 1,957,755 to 1,957,961
bytes (SHA-256 prefixes `550b10b7ffe6` and `74eb63c911f7`).

On each of 14 warm single-operation Three checks, entries to the
prototype Get (`$1500`) fell from one to zero. Its entry helper (`$1881`)
ran twice instead of three times. No other entry count changed. In the
O4 disassembly the probe precedes the original call with the prototype,
key and receiver. The ambiguous-own-key branch bypasses the probe.

Comparing every O4 code section body by index, only the two literal
readers changed in each module. They grew by 90 bytes each in MagicString
(`$682` and `$683` of 772 functions) and 91 bytes each in Three (`$1669`
and `$1670` of 1,976 functions). Neither object layout nor the local
count changed.

### Validation

The four Vitest suites for #9496, #9683, #10293 and #10353 passed
all 26 tests with one worker. TypeScript 7, Biome lint, Prettier, the
line and function budgets, coercion sites, oracle ratchet, dead
exports, import cycles and IR layering checks passed locally.
