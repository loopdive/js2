---
id: 11018
title: "Locate warm React costs inside application functions and property access"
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
---

## Problem

The [React handover](https://github.com/loopdive/js2/pull/8775#issuecomment-8287848102)
measured 45% of warm time in closures and 26% in property helpers. Neither number
identifies which operations a general compiler rule should address.

## Requirements

- Use the production 500-product workload with 150 renders per phase. Record the
  source revision, bundle hash, compiler settings, machine, Node version and raw
  paired warm times for seven fresh processes per engine. Require matching result
  lengths and checksums for both phases.
- Keep profiling separate from timing. Check the warm clock boundaries and sample
  counts. Attribute self time inside the seven named functions and the leading
  property helpers. Separate caller costs from helper self time.
- Identify a measurable general rule to investigate first, its safety conditions,
  which folders it needs and a second workload to test. Retain the general path.
- Have an independent session check the evidence and conclusions. No compiler
  changes or speed claims from a profile alone.

## Implementation Plan

Use the handover scripts from f6da0b1637 in a private scratch directory on main
f66db30f0b. Compile the same bundle for standalone WasmGC with WASI, level 3 and
function names. Compare with Node in alternating order. Inspect the emitted Wasm
and warm CPU samples. Check source identities against this build. Keep probes out of compiler sources. Record concurrent load.

## Result

[Raw pairs, hashes and counts](../../benchmarks/wasmgc-property-costs.json)
come from the production React and React DOM driver. In fork/bench at the pinned
driver revision, run `npm ci --ignore-scripts` and `node bundle.mjs OUT react`.
Use the [handover tools](https://github.com/loopdive/js2/tree/f6da0b1637856bbffde3361d46bec7a246b92b40/benchmarks/npm-programs)
with the name logger in a scratch copy. Run `DBG_NAMES=1 node --max-old-space-size=9000 --import tsx build.mts OUT/react.js standalone react.wasm names`
from the compiler root with the tool path adjusted. The 1,561 name records match
the handover. Use run.cjs for each fresh process and the second times line.

Median warm time for 150 renders was 138 ms JS and 1,167 ms standalone WasmGC
(ratio of medians 8.46×, median paired ratio 9.11×). Both phases in all 14 processes returned the same length and
checksum. The machine was shared with WASI tests during timing (19:39 UTC).
This measures a gap on this host. It cannot establish a change since the handover.

In three separate warm.cjs runs at 300 µs, clock reads four and five of five
delimited the warm phase. Weight leaf frames by timeDeltas, omitting each initial
inspector post (6,711 samples retained). Using the handover groups, application
closures accounted for 41.92% and property helpers for 26.11%. The table pairs
self time with selected direct calls per render counted in a separate module.
Callee time is excluded from the caller's share.

| Bundle function | Line | Self | Selected calls per render |
| --- | ---: | ---: | --- |
| createElement | 394 | 4.00% | 42,871 proxy tests, 2,172 wide writes |
| retryNode | 4488 | 3.59% | 37,576 wide reads |
| pushStartGenericElement | 1413 | 3.46% | 71,306 stack depth checks |
| pushComponentStack | 3745 | 2.77% | 17,369 wide reads |
| renderElement | 3944 | 2.59% | 29,236 wide reads |
| escapeTextForBrowser | 874 | 2.14% | 7,511 string concatenations |
| flushSubtree | 5370 | 2.12% | 18,520 dense element reads |
| renderNode | 4858 | 2.07% | 45,424 wide reads |

For counts, strip local names (nolocals.mjs) and disassemble with Binaryen.
Snapshot exported counters at the same two clocks. Count direct calls including
tail calls and cross-check their sums against helper entries. In this build
only, test receiver type `$308` for wide records and non-null field 1 of `$5`
for a property table. Count `struct.set $768 1` in the ordinary branch of
`__module_cold_chunk_wide_write` after the descriptor checks (WAT line 2804213).
The other store in the array branch had zero hits. Check the same results after
reassembly. Never time the probes.

Wide reads spend 8.10% in the main helper and 4.83% in its fallback. About
24,045 of 195,683 reads per render reach that fallback. Writes have a different
shape. Of 48,815 wide writes per render, 48,773 reach the fallback (3.77% self),
48,772 have a table, and 46,600 update an existing ordinary entry. The fallback
calls findOwn 48,772 times. Its 3.24% self share spans all callers. Counts give
opportunity frequency only. Zero positive proxy tests cannot justify removing checks.

At fallback entry, count the ordinary checks of `js.object.try-write-own-data`
without its final store, only on receivers with an existing table. In two runs
the checks accepted exactly the 6,990,000 calls that updated an ordinary entry.
Both matched the control totals and outputs. A first probe without the table
guard added 18 fallbacks per render and was discarded. The lookup can create
a table on a live wide record. Even a guarded lookup can populate caches.

## Next experiment

Trace same-receiver literal-key Set sites routed through `placedWrite` in
`src/backend/wasmgc/program`. Computed writes in `src/ir/program` already probe
`js.object.try-write-own-data`, which itself gets a wide guard. Check whether
whole-program receiver and key facts can route proven ordinary own writable
updates to that operation's ordinary body without repeating a guard or lookup.
The 46,600 stores are an upper bound on eligible sites' executions. Reuse the descriptor checks
and invalidate facts across mutation or escape. Keep the general setter for
unknown receivers, exotic objects, proxies, accessors, inherited or read-only
properties, misses and changed descriptors. Preserve existing wide-record paths.
Use a profile only to decide which proven specialisations to retain.

Measure total lookups including misses, fallback counts, output size and uninstrumented paired times on React
and Zod. Test descriptor changes, collisions and prototype setters. Reject any
semantic or speed regression. No compiler folder is reserved by this investigation.

Independent review checked the source revisions, hashes, pairs, samples and
store counts. It narrowed the proposed rule to avoid duplicating the computed-key probe.
