---
id: 8479
title: "Keep growing dense arrays packed across indexed and method reads"
status: wont-fix
completed: 2026-12-24
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8461, 8452, 8536]
assignee: "ttraenkler/codex"
---

# Keep growing dense arrays packed across indexed and method reads

## Evidence

On 22 December 2026 a standalone IR experiment on 652033c709056 plus
the ordered keys change from #8485 kept 14,811 of 16,433 one-value
pushes on the fast path (previously 9,693). The complete warm Acorn
parse took 7.255 ms versus 7.409 and 7.469 ms for two identical controls
in seven rotated groups. Retained bytes per AST fell from 5,478,403 to
4,801,811. Verify the cleaned change separately on its own parent.

## Implementation Plan

- In the WasmGC program backend, reuse the existing packed array slots
  and dense vector type for contiguous growth beyond four elements. Share
  the indexed prototype absence proof and the existing table conversion.
  Bound growth by cached keys. Never widen the common object layout.
- Reuse the same storage guards for length and exact numeric reads. Keep
  holes and general property operations on the ordinary path. Reuse the
  live prototype data descriptor check for both method read signatures.
  Preserve the original receiver and execute accessors exactly once.
- Keep storage transitions separate from method selection. Share helpers
  for both read signatures and avoid duplicating table or guard emitters.
- Exercise growth, conversion, sparse arrays, mutations, own overrides,
  enumeration and accessors. Compare ES5 and ES2015 array tests with
  the parent. Check complete ASTs, tokens, API and mutation controls,
  then measure warm time, module size and retained bytes separately.

## Implementation and validation

The fifth contiguous push moves the first four values into a private
vector. Its capacity doubles up to the cached index key limit. Only a
packed array with a null property table and a count above the inline limit
can use that vector. Existing dense one-item arrays retain their own
storage, including the distinction between an empty array and a hole.
Both paths check live prototype links, probe all unproved indices and
materialize a complete property table on escape.

Both signatures of a literal push or pop read now check the live
descriptor. A miss defers to the original Get, with its original receiver.
The optimization does not embed a builtin function identity. An instrumented
self-parse recorded 14,811 fast returns out of 16,433 single pushes against
9,693 on the parent. The tests exercise 2,294 packed pushes, growth through
the cache limit, index conversion, inherited setters, shadowing and getters.

The review removed four unused locals and the unused probe emitter from
the direct reader. The methods now share the packed guard, the numeric
readers share one exact unsigned conversion, and the final inline slot
needs no equality test. Counters now identify the actual packed length
guard and count prototype probes on both append paths. An independent
second review found no remaining issues.

- Typecheck and 52 focused tests across eight files passed.
- A local exact manifest on the standalone Prepared IR path passed on both
  revisions. ES5 13/13, ES2015 11/11, untagged push/pop 21/21.
  The source hashes agree for all 45 rows and the runner verified IR on
  every row. The first setup attempt lacked a compiler bundle. Both bundles
  were built before the comparisons. No full edition run locally.
- Unchanged Acorn 8.16.0, ECMAScript 2025 module mode, runtime UTF-16 input,
  no imports or abort bodies. Each revision matched all 23 ASTs, 41,890
  tokens, two API cases, three input replacements, seven mutation controls,
  256 further programs and 112 boundary cases with 39,141 AST nodes.

## Direct comparison with 652033c709056

Ten processes measured the full warm Acorn parse at 7.507 ms, against
7.795 and 7.769 ms for two copies of the parent, 4.189 ms
for native V8 and 75.895 ms for historical direct Wasm. Paired time
changed by -3.95% versus the center of the controls (10/10 groups faster).
The candidate reaches 0.554× V8. The final module shrinks by 2,236 bytes.

Median allocation fell from 7,726,472 to 6,970,357 bytes per parse (9.8%).
Retained bytes per AST fell from 5,478,403 to 4,801,811 (12.4%). Native
V8 allocated 5,547,680 bytes and retained 3,695,807. Historical direct Wasm
allocated 23,658,420 bytes. It has no matching retained-AST measurement.

Node 25.9.0, 48 warmups and 25 rotated blocks per process, two samples per
lane in each block. The two controls have identical hashes. The historical
direct module embeds the same source. Measured in milliseconds. Read/hash,
module load or compilation, initialization, input transfer, harness startup
and the first parse are separate from steady-state parsing. V8 loads JS.


| Variant | Warm | Paired time | Wins | V8 speed | Wasm bytes | Cold | Read/hash | Load/compile | Init | Input | Harness |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| parent | 7.795 | +0.18% | 3/10 | 0.538 | 2372356 | 73.466 | 1.631 | 7.296 | 20.338 | 9.826 | 26.022 |
| direct | 75.895 | +869.18% | 0/10 | 0.056 | 2925509 | 306.216 | 1.847 | 7.814 | 27.071 | 0.005 | 25.826 |
| parent copy | 7.769 | -0.18% | 7/10 | 0.540 | 2372356 | 74.552 | 1.594 | 7.29 | 20.033 | 10.159 | 26.146 |
| candidate | 7.507 | -3.95% | 10/10 | 0.554 | 2370120 | 72.732 | 1.573 | 7.367 | 19.622 | 9.864 | 26.356 |
| v8 | 4.189 | -46.09% | 10/10 | 1.000 | — | 19.653 | 0.568 | 2.407 | 0.001 | 0.001 | 25.711 |

One concurrent build per revision under variable load. These measurements
do not establish a compiler speed change. Prepared compilation took 61.42 s
on the parent and 65.22 s on the candidate. Binaryen took 48.75 and 75.78 s,
omitting its unsupported flatten pass in both O4 builds. External profiling
and final emission took 1.69 and 2.11 s respectively. The raw module grew
from 2,421,892 to 2,422,653 bytes before optimization and profile replay.

- Source SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`
- Parent SHA-256 `655246f56f7e360032e71fcd0542ba285423c719f5beaf55ed478529b93d62a1`
- Candidate SHA-256 `5e4f84f60fd7d9276fead469fa475a79c655b8d7ad1206f3300e371d7d189999`

## Superseded on 24 December 2026

This storage never reached main. The dense arrays of #8536 landed first. They keep the elements
of an array in a sequence on both backends, so the packed arrays of WasmGC and the passes tied to
their layout were removed when #7682's stack took over main.

The measurement is in #8396.
