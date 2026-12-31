---
id: 9922
title: "Measure fewer Wasm crossings per synchronous page request"
status: done
updated: 2026-12-27
completed: 2026-12-27
created: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
related: [9168, 9449, 9851, 9911]
---

# Measure fewer Wasm crossings per synchronous page request

On main 52480f737dd96 a lit-html update uses three DOM operations and 15
calls to the numeric import. Replaying recorded replies still takes
1.67–1.98 µs against about 0.8 µs per native update with an element root.

## Implementation Plan

- Compare the existing page library with a local experiment that packs
  short requests for acknowledged names into exactly represented numbers.
  Preserve the number and order of actual DOM operations. No package,
  method or property name checks. Do not cache permission decisions.
- In src/ir-option/page-library.ts keep one finishRequest for waiting,
  text acknowledgement, reply consumption and throws. In
  src/runtime/page-line.ts decode into the same dispatch and reply path.
  Keep any shared message constants in src/shared/contracts/page-abi.ts.
  Preserve compatibility with ordinary requests and hosts that return
  zero for start. Test nested calls, interrupted requests, negative zero,
  payload limits and the relative order of callbacks and mutations.
- Check every decoded request and reply across the two adapters. Measure
  both Prepared targets with the pinned Lit benchmark in both root modes,
  rotating order alongside native JS, before deciding whether to ship.
  Check compiler time, first render, warm updates and module size.
  If fewer crossings do not yield a clear win, keep the evidence and
  identify the remaining work before adding a new protocol.

## Results on 2026-12-27, main 69bdfd2016d41

The warmed lit-html 3.3.3 benchmark on Node 25.9.0 uses setAttribute,
a nextSibling read and a data write. Capturing each request and reply
for 256 updates gave 768 pairs. All matched on each backend and each
root in all four pairings of old and new program and host. The upgrade
reduces 15 numeric crossings per update to 4, including the call's
writeback word. Mixed pairs still use 15. The order and count of the
actual DOM operations are unchanged.

The first trial expanded packed messages into another number array.
It saved only 1.03–2.42% in the initial four-process comparison. Direct
decoding avoided the reconstruction. The final scheme treats both
argument positions alike. Each can hold a nonnegative integer through
510 or one of the first 512 acknowledged strings. The member must be
among the first 1024 known names. Receivers outside the first 65,536 objects, missing texts, negative zero and other payloads
stay on the existing stream. The shared reply writer, page access checks
and callback handling apply to both paths.

The independent review found a stale interrupted stream. A regression
test reproduced dispatch on a later bare SEND. Clear the stream before
calling the page and reject an empty SEND. The test passes and the
follow-up review accepted the fix.

## Measurement method

The driver from benchmarks/lit-render.mjs runs both versions with the
same source on separate jsdom pages. Check 512 mutations with old values
in a validation batch. Check markup, checksum, paragraph identity and
the sibling outside the mount throughout. Rotate execution order and
alternate setup order across processes. Each process runs 30 warmup and
60 measured batches of 256 updates per lane. The native lane uses V8.
The direct path still needs TreeWalker_set_currentNode and
TreeWalker_nextNode outside page@1. Its compile took 2,982 ms and the
module measured 526,113 bytes. There is no comparable direct runtime.

The WasmGC module grew from 936,611 to 942,322 bytes and the linear
module from 1,183,074 to 1,190,701. Compiler and O4 times in ms were
7,091 + 1,860 and 7,217 + 2,476 on the parent. The corresponding trial
took 7,335 + 1,877 and 7,200 + 2,387. These single builds do not
establish a change in compiler throughput.

## Why allocate 16 bits to the receiver

On the earlier base 52480f737dd96, the 10-bit receiver trial saved
4.69% on WasmGC and 4.63% on linear memory for an element. It saved
4.06% and 4.43% on top of the proxy lookup and short tuple changes
from PRs 9658 and 9689. Together the three saved 8.28% and 8.91% vs.
that base. With 1024 objects already registered on a document, the
trial missed every warm request and cost 1.27% and 1.61%. The new
layout spends two fewer bits on each of the member and argument slots
to extend the receiver range. The 1024 extra objects now leave all
three warm requests eligible. The combined figures above apply only
to the earlier trial.

## Current measurements on 69bdfd2016d41

Six processes for each root, four for each diagnostic. Warm µs per update
are pooled medians. Time saved and speeds are medians of paired samples.
Every process in the first three rows saved time on both targets.

| Root | Native V8 | WasmGC | Linear | Saved GC / linear | Speed GC / linear |
| --- | ---: | ---: | ---: | --- | --- |
| Element | 0.797 | 4.471 → 4.254 | 3.969 → 3.788 | 5.22% / 4.72% | 0.188× / 0.211× |
| Document | 0.671 | 3.963 → 3.765 | 3.457 → 3.228 | 5.10% / 6.26% | 0.179× / 0.208× |
| Document with 1024 prior objects | 0.657 | 3.971 → 3.728 | 3.444 → 3.245 | 5.79% / 6.03% | 0.177× / 0.202× |
| Document with offer suppressed | 0.660 | 3.947 → 4.056 | 3.433 → 3.515 | −2.66% / −2.09% | 0.164× / 0.189× |

The last row simulates an old host by returning zero for ordinary starts
in both lanes. The fallback keeps the original calls and pays for the
eligibility checks. Upgrade the host alongside the module for a speedup.

Phase medians before → after. Module construction can use V8's code
cache. For native JS the corresponding phase is import. The empty
batch measures a call with zero updates. First render was often slower.

| Root | Target | Module or import ms | Init ms | First render ms | Empty µs |
| --- | --- | ---: | ---: | ---: | ---: |
| Element | V8 | 3.06 | — | 2.16 | 0.125 |
| Element | WasmGC | 2.15 → 2.21 | 13.87 → 13.97 | 14.97 → 15.97 | 0.167 → 0.167 |
| Element | Linear | 0.93 → 0.94 | 9.81 → 10.00 | 11.07 → 13.51 | 0.188 → 0.188 |
| Document | V8 | 3.07 | — | 3.00 | 0.125 |
| Document | WasmGC | 2.15 → 2.19 | 14.02 → 14.28 | 15.70 → 15.29 | 0.188 → 0.188 |
| Document | Linear | 0.96 → 0.97 | 10.08 → 10.15 | 11.59 → 12.62 | 0.188 → 0.167 |
