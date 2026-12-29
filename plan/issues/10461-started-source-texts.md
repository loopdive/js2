---
id: 10461
title: "Keep oversized function sources lazy across WasmGC startup"
status: done
completed: 2026-12-29
created: 2026-12-29
updated: 2026-12-29
sprint: current
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
horizon: s
feasibility: hard
task_type: performance
area: compiler
goal: npm-library-support
related: [8853, 9059, 10008]
---

# Keep oversized function sources lazy across WasmGC startup

TypeScript's dynamic transpile module contains overlapping text in the
startup arrays and in the stored text segment. On the earlier reference
build, 31,288 of 50,320 disjoint blocks of 128 UTF-16 units from the text
segment also occurred in the numeric array segment. This measures overlap.
Only a source whose references and backing array permit moving it is a
candidate. The run on main starts at `fe7b22281bd4`.

## Implementation Plan

- Inspect the live `StartedHeap` after evaluation. Identify complete flat
  strings used solely as function source and exclude ordinary aliases,
  exported values and shared character storage. Preserve the existing
  startup budget and the separate RegExp module.
- In `src/backend/wasmgc/startup/evaluated-startup.ts` and
  `src/backend/wasmgc/startup/constant-objects.ts`, keep eligible sources
  visible to the text pass without having the loader fill their arrays.
  Reuse the representation checks in `src/backend/wasmgc/texts/literal-texts.ts`
  and the single store and reader in `src/backend/wasmgc/texts/stored-texts.ts`.
- Check exact repeated source reads including CRLF and unpaired surrogates,
  independently used strings, disabled startup and normal program results.
  Compare the emitted data to a control including a source above 10,000 units.
- Compare fresh TypeScript builds using identical inputs. Report module bytes
  separately from compiler, startup and full transpile timings. Count automatic
  Wasm startup once inside instantiation and retain Node and Bun references.

## Result

Startup already walks the surviving object graph to count uses. The
counter now visits the edges directly, without copying all the fields
into a temporary array. It also exposes the number of users to the
source-text pass.

When the only surviving uses of a complete flat string are the last
source fields of unambiguous records, reserve a descriptor in the
existing text store. A source must have a private array larger than
10,000 UTF-16 units. The loader can refer to the descriptor without
filling that array. Existing text decoding materializes it on demand.
An ordinary alias, shared array, slice, populated cache or ambiguous
structural type keeps the normal loader. The separate module path is
unchanged.

### TypeScript 5.9.3

Two fresh standalone WasmGC builds used the same TypeScript source
(`3ae902c92cc4`), Node 25.9.0, runtime-dynamic input and the same
base `fe7b22281bd4` on 2026-12-29. The local copies recorded the
revision and compiler patch separately. The npm report budget was
3,900 seconds. The command requested O4 and the size policy selected
O1 in both runs. The candidate includes the stricter layout checks.

| Measurement | Base | Candidate |
| --- | ---: | ---: |
| Raw module, bytes | 64,803,172 | 55,745,286 |
| O1 module, bytes | 54,286,443 | 45,228,320 |
| Numeric array data, bytes | 17,544,073 | 7,510,441 |
| Text data, bytes | 7,742,018 | 8,718,003 |
| Prepared compilation, seconds | 721.80 | 1,173.13 |
| Binaryen, seconds | 39.73 | 45.60 |

The O1 module saves 9,058,123 bytes (16.69%). Compile times are
single runs with different concurrent system load. The candidate
took longer in this run. A second build before tightening the guards
produced byte-identical raw and O1 modules. The O1 hashes start with
`32a4c222ea71` and `6cd6a43191a0` for the base and candidate.

Both benchmarks returned the expected checksum of 47 on the first
call. Instrumented copies of the raw modules exposed the full string
results for 143 input variants. Both matched Node on every UTF-16
code unit. Timings use the uninstrumented binaries.

### Timing the same binaries

Seven rotations started a fresh process for every variant. The cold
time covers process launch through exit after a single transpilation.
The automatic Wasm start runs inside instantiation. These modules
export no additional initializer. The harness column includes process
launch and teardown and the remaining unassigned time. All entries
are independent medians in milliseconds, so the columns need not sum.

| Cold start | Disk read | Wasm compile | Instance and start | JS load | First call | Harness | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC base O1 | 4.96 | 51.86 | 72.08 | — | 140.89 | 43.67 | 330.54 |
| WasmGC candidate O1 | 4.23 | 50.17 | 65.60 | — | 150.27 | 41.57 | 317.89 |
| Node 25.9.0 | — | — | — | 114.98 | 19.32 | 33.55 | 171.54 |
| Bun 1.5.0 | — | — | — | 174.51 | 18.80 | 17.07 | 209.06 |
| Bun 1.5.0 executable | — | — | — | 3.77 | 1.09 | 11.49 | 17.96 |

The warm series used the same seeded driver in every runtime. Each
process performed 8,000 warmups followed by 6,000 timed calls in 60
batches. For each configuration we report the median of seven
per-process means, in microseconds per transpilation. The workload is
a small runtime-supplied TypeScript input. It measures the full
`transpileModule` call, including obtaining the output length.

| Warm workload | µs per call |
| --- | ---: |
| WasmGC base O1 | 320.54 |
| WasmGC candidate O1 | 305.58 |
| Node 25.9.0 | 169.07 |
| Bun 1.5.0 | 81.61 |
| Bun 1.5.0 executable | 43.96 |

System load varied from 7.5 to 14.2. The candidate won three of the
seven paired comparisons with the base. Its median paired speed was
0.53× Node and 0.15× the Bun executable. The individual process
medians above can give a different impression of the change. Median
peak process RSS for the warm runs was 750,080 KiB on the base and
708,080 KiB on the candidate. This includes the host.

To check the warm difference, ten additional processes instantiated
both O1 binaries in alternating order. Each ran 12,000 warmups per
module and timed 160 alternating pairs of 100 calls. The median of
the process means was 248.42 µs for the base and 248.54 µs for the
candidate. The median paired change of those means was +0.86%
(range −3.73% to +6.32%). Four more processes paired the base with
itself and gave +0.73% (range −0.33% to +4.38%). The data support
the module size reduction. A warm speed improvement remains unproven.

### Checks

All 72 tests in seven targeted suites passed on both the original and
the refreshed base (`25f70e645257`). They include repeated reads after
startup, CRLF, non-BMP characters, isolated surrogates, a surviving
ordinary alias, and canonical type collisions. The 80 scoped Test262
`Function.prototype.toString` cases passed on both standalone WasmGC
and Linear Memory before and after the patch on `fe7b22281bd4`. No
edition-wide local run was made.
