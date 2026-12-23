---
id: 8047
title: "Reuse inherited descriptor pairs across guarded method reads"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7996, 8032, 8044]
assignee: "ttraenkler/codex"
---

# Reuse inherited descriptor pairs across guarded method reads

## Evidence

On 16 December 2026 at `b903fbb94db1c`, Acorn 8.16.0 parsing its 230,975 bytes as an ECMAScript 2025 module on Node 25.9.0 arm64 made 349,448 own and 181,886 parent layout calls in 41,891 entries to nextToken. The standalone Prepared IR path spent 41.49% of 24,368 CPU samples under that function. Its ARM64 body used 14,288 bytes versus 3,912–4,056 for V8. V8 inlines several scanner methods and guards their targets.

A preliminary local cache of validated closures took 26.59 ms warm against 27.41 ms for main, 72.41 ms for historical direct Wasm and 4.08 ms for native V8. A global invalidation stamp took 26.57 ms for 36 extra write barriers. Caching resolved cells alone avoids dependencies on closure bag stability, argument provenance and global mutation tracking.

## Implementation Plan

- In the standalone WasmGC receiver pass, match the exact pair of pure own lookups with an intervening parent null and flag check. Use the existing per-array and offset proofs from `receiver-helper-sites.ts`. Preserve the two branch depths, key, receiver, prototype, descriptor local and all observable continuations.
- Share the private slot numbers in `receiver-helper-lookup.ts`. Emit a direct path in `receiver-layout.ts` only for a matching literal and an absent own property, with the actual current parent and a live parent cell. Reuse the two slots retired in place on insertion. Leave descriptor, closure, bag and SameValue checks in the consumer.
- Require two direct array reads on a warm inherited hit without helper calls or additional persistent state. On a miss use the original resolver before any observable effects. Compare generated code and full warm parses to two identical controls, V8 and historical direct Wasm. Track bytes, startup and heap separately.
- Exercise stale keys, wrong prototypes, re-insertion, shadowing, changed data, accessors and reentry against native JavaScript. Check the real warmed path independently of the fallback. Preserve raw and O4 ASTs, both token streams, public API checks, selected test262 verdicts across editions, and exact JS-environment output.

## Result

The receiver pass recognizes two raw lookups around a checked parent edge. A hit reads two existing slots. A null own slot proves absence. A null property value still has an own entry and must use the resolver. A parent slot contains a live descriptor or a tombstone. The fast arm checks the literal, the actual parent and its flags. The original code checks the selected descriptor and current function, including its current bag and method source. This removes no user-visible lookup effects.

The first exploratory comparison of three versions that retain all source checks measured 26.39 ms for independently inlining the two helpers, 26.33 ms for a saved layout, and 26.20 ms for the pair. The respective O4 costs were 2,091, 1,589 and 930 bytes. A push hook overlapped part of that comparison. The table below reports the separate confirmation run after the other work ended. Refactoring the cold continuation reproduced the exact raw and O4 artifacts of the pair prototype.

| Build | Compiler s | O4 s | Harness ms | Read and hash ms | Load ms | Init ms | First ms | Warm ms | CPU ms | Wasm bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Base | 42.16 | 36.94 | 31.552 | 1.471 | 9.532 | 21.147 | 103.829 | 26.584 | 26.589 | 2,880,070 |
| Identical base | – | – | 31.330 | 1.440 | 9.536 | 21.258 | 104.330 | 26.501 | 26.508 | 2,880,070 |
| Paired lookup | 32.45 | 40.60 | 31.046 | 5.088 | 9.422 | 20.983 | 104.393 | 25.994 | 26.003 | 2,881,000 |
| Historical direct | – | – | 31.719 | 7.170 | 6.845 | 23.136 | 260.215 | 70.321 | 70.149 | 2,925,509 |
| Native V8 | – | – | 31.353 | 0.941 | 2.183 | 0.054 | 16.513 | 3.929 | 3.906 | – |

The complete warm parse took 25.994 ms against 26.584 and 26.501 ms for identical controls, 70.321 ms for historical direct Wasm and 3.929 ms for native V8. The paired change was −2.00% with 20 wins in 20 groups. Throughput was 0.151× V8. The fourth through seventeenth ordered group changes span −3.20% to −1.56%. The duplicate control differed from the base by −0.41%. First-parse time changed by −0.33% in the paired comparison.

Each process group rotated the lane order and alternated direction, warmed each lane 20 times and ran 15 paired blocks of two full parses, for 600 timed parses per lane. The denominator for a block is the mean of the two identical controls. The reported change takes medians within and across groups. Load includes Wasm module compilation or JS loading. Compiler and O4 times are single observations under different loads. Binaryen omitted its unsupported flatten pass for standardized `try_table`. The two O4 SHA-256 prefixes are `1d4ea54ab3a9` and `a487c6dfa383`.

Separate heap probes estimated 10.96 MB allocated per parse and 6.28 MB retained per AST on both IR builds. V8 used 5.94 MB and 3.75 MB. Direct Wasm allocated 23.66 MB with no retention measurement.

## Generated code

- Below nextToken, the two layout calls fell from 531,334 to 167,572 per parse. The five remaining parent probes populate the cold slots. This function grew from 14,288 to 15,136 ARM64 bytes. Its static load count rose from 1,139 to 1,209. Native V8 emitted 272–284 loads.
- Whole-module instrumentation of separate O4 copies counted 8,126,477 → 7,696,735 direct calls, 58,420,956 → 57,561,486 conditional branches, 27,922,675 → 27,707,811 struct reads and 20,449,203 → 20,234,339 reference tests. Array reads increased by seven. Allocations via struct.new remained 130,364. The instrumented entry returned 422 top-level nodes and the counters repeated exactly on three full parses after warmup.
- Independent review confirmed two array reads and no call on an inherited hit. It caught an unregistered module and insufficient coverage of a warm key change. Both were fixed before release.

## Validation

- The eleven fresh-realm scanner cases match Node, including in-place changes to each method, deletion, shadowing with a function or null, a throwing getter, and reentry via a setter. Three scans make three cold parent lookups and six direct hits. A second fixture forces a method key mismatch or wrong parent only on the warm scan. Each takes the original lookup and keeps the observable result.
- Both raw and O4 versions matched 23 ASTs, two public API cases and 41,890 tokens in each of the parser and tokenizer streams. Each stream rejected four deliberate corruptions. The modules have no imports and the compiler reported zero abort bodies.
- All 826 selected test262 receipts matched the base file by file on verdict, reachability, path verification and diagnostic. Both runs reported 545 passes (441 verified), 182 compile errors and 99 runtime failures, exiting 1. No verified binary length changed. This is a scoped regression comparison.
- JS-environment output matched all 15 binary hashes and 11 refusals. Type checking, compiler inventory, lint, formatting and both budgets passed. The full architecture audit remains incomplete. The advisory retirement report still lists two nonliteral dynamic imports.
