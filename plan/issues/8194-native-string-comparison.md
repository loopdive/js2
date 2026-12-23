---
id: 8194
title: "Forward native strings directly to the Prepared equality provider"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [7834, 7354]
assignee: "ttraenkler/codex"
---

# Let the equality provider choose when to flatten

On 617b577dab2b the standalone Acorn self-parse executes 223,654
flatten calls from strict equality and 51,048 from SameValue. The native
comparator accepts two AnyString values. Both eager and lazy implementations
check their representation before touching character data. The lazy one
can reject by identity, length or unequal nonzero hashes first.

## Implementation Plan

- Describe the argument representation at the two native resource call sites.
  Preserve the flat-input default for all other builders and the legacy path.
- Keep the original value evaluation order, type dispatch, equality algorithm,
  flatten reservation and numeric semantics. Carry the exact previous source
  through the authenticated historical replay.
- Compare direct forwarding with an extra early length check as in V8
  Turboshaft. Check generated calls and ARM64 code separately from latency.

## Acceptance Criteria

- Compare computed strings, unequal lengths, Unicode, different operand types,
  observable evaluation order, NaN and signed zero against Node.
- Run the full warm Acorn parse with duplicate control, V8 and direct Wasm.
  Check AST, token and API results and run ES5 and ES2015 controls.

## Verification

On 617b577dab2b the staged compiler reproduced the raw Acorn module
3da078ea758279f8d6bbb2dba56ae783f8156d978b3ef62619c8572d22de7c2e.
Raw and O4 matched 23 ASTs and both APIs. The token check matched 41,890
events in each stream and rejected four mutations. All 248 previously
passing Test262 controls passed on verified standalone IR (187 ES5, 50
ES2015 and 11 others). Typecheck and 97 focused tests passed. The separate
3518 suite passed 33/38 on both main and this change. Its same five
dependency and body mutation assertions already fail on the base.

Eight paired groups on Node 25.9.0, unchanged Acorn 8.16.0 parsing its
own source as a 2025 module. Warm medians in ms were 20.62 control, 20.57
identical copy, 20.45 forwarding alone, 20.36 with length, 70.99 direct
and 4.44 V8. The small timing difference is inconclusive. Candidate
compiler and O4 took 34.41 and 26.54 seconds in a single build. Process
and harness startup took 32.17 ms, read and hash 3.23 ms, module compile
9.58 ms, initialization 17.22 ms and first parse 104.77 ms.

O4 grew from 2,801,855 to 2,801,910 bytes. Dynamic direct calls fell from
6,697,249 to 6,294,901 per parse. ARM64 strict equality shrank from 1,604
to 772 bytes and SameValue from 2,180 to 1,360 bytes. The earlier length
check follows the identity and length ordering in Node v25.9.0 V8
Turboshaft machine-lowering-reducer-inl.h, lines 2719-2733.
