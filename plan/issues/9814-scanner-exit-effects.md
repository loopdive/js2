---
id: 9814
title: "Reuse the scanner parent proof across exceptional exits"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9809]
---

## Implementation Plan

- Trace the rejection of the prototype proof in
  `src/backend/wasmgc/program/ascii-dispatch-parent.ts` through the direct
  callees of the native scanner. The ordinary data helper constructs an
  error at six exits. A flag store in the constructor currently invalidates
  the proof for all returning paths.
- Separate direct calls immediately followed by a throw from returning
  calls. Retain the full effect audit if an exception can be caught.
  Do not remove any emitted error construction or throw.
- Cover handler scope, shared calls and returning alias effects in
  `tests/prepared-ascii-token-region.test.ts`. Check the emitted operations
  and native size, full warm self-parse, exact trees, tokens, public APIs and
  mutations with the external training input kept separate.

## Result

The proof failed along the path from an ordinary lookup through dense
element exposure and ordinary data definition to TypeError construction.
The six calls that introduced the flag write are immediately followed
by throws. No exception handler can return control to the audited region.

One worklist of unique instruction arrays replaces the function set and
separate traversal cache. A direct call immediately before a throw can
wait until a handler is found. The first handler queues all deferred
bodies and disables deferral. Returning calls always queue their targets.
This also rejects unknown indirect tail calls. All executable throws,
lookups and recoveries stay in place.

## Checks

The new test failed on the parent. The ten token region tests pass,
including handler discovery before and after the exceptional edge, a
returning use of the same call instruction, alias writes and the optional
scanner routes. Typecheck passed. Independent review approved and suggested
covering the returning use after deferral and indirect tail calls. Both
are included.

The broader 11-file comparison had 42 passing and four failing tests on
the branch, 41 passing and the same four failures on a clean parent
archive. The failures concern ordinary reads for small prototypes, the
cursor identity counter, the nested receiver hit counter and the forced
lookahead trap. The assertions were left unchanged.

Acorn 8.16.0 was supplied as runtime input. The regular build and a local
integration of PRs 9548, 9555, 9564, 9569 and 9576 passed all 23 exact AST
checks, 41,890 tokens including EOF and two API checks on raw, O3 and
branch-profiled O3 corpus modules. Both mutation drivers matched all 522
cases before and after O3.

## Generated code

Separate instrumentation counted 161,012,958 to 159,635,845 operations
per regular parse. TurboFan instruction size of nextToken fell from
10,008 to 9,000 bytes. Raw module size fell from 1,710,941 to 1,710,732
bytes and O3 from 1,517,334 to 1,517,062 bytes.

With both external profiles the local integration went from 161,360,796
to 159,983,683 operations. This includes 337,265 fewer struct reads,
168,620 fewer reference tests and 281,053 fewer conditional branches.
Direct calls rose from 943,982 to 943,986. In the combined next and
nextToken body native code fell from 17,912 to 17,136 bytes. O3 module
size fell from 1,701,644 to 1,701,212 bytes. Neither input nor profile
contains a precomputed parse result.

## Warm self-parse

Node 26.15.1 on ARM64, uninstrumented O3. Eight alternating groups each
used 72 warmups and 32 rotating paired blocks of two parses per lane.
Each Wasm lane has a byte-identical copy. Medians use the mean of copies
within each block. Factors use ratios before aggregation. Training for the
profiled integration was confined to esbuild and Axios.

| Build | Wall ms | Thread CPU ms | Paired wall / V8 | MAD of ratios |
|---|---:|---:|---:|---:|
| Stock V8 | 3.8924 | 3.8440 | 1 | 0 |
| Main default | 8.5742 | 8.4607 | 2.18873 | 0.0221 |
| Branch default | 8.4698 | 8.3818 | 2.17307 | 0.0577 |
| Profiled integration before | 6.8258 | 6.7406 | 1.75399 | 0.0360 |
| Profiled integration after | 6.6693 | 6.6037 | 1.73617 | 0.0292 |

Paired wall and thread CPU changes were −1.12% and −1.04% by default
and −0.76% and −0.92% in the integration. Default controls differed
by up to 1.10% wall. The integration wall delta had a MAD of 0.88
percentage points. The change removes repeated work and shrinks native
code. These measurements do not establish a reliable elapsed time gain.
