---
id: 9831
title: "Format long unsigned counters without repeated division loops"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
feasibility: medium
task_type: performance
area: runtime
goal: npm-library-support
related: [9213, 8552]
---

# Format long unsigned counters without repeated division loops

## Problem

The runtime-input clsx and cookie drivers both format a different integer on each iteration. Beyond the pool of small texts, the shared index formatter divides once per digit to find the required storage and again to fill it. This also applies to numeric property names.

## Implementation Plan

- In `src/runtime/wasmgc/values/string-index-key-body.ts` select the exact size of long uint32 text with unsigned comparisons against powers of ten. Emit independent constant divisions and one fixed sequence. Reuse the compact decimal loop for short texts, the property key helpers and the wider integer path. Preserve the existing pool and flat string layout.
- Keep one digit generator for all four sizes, reuse the emission helpers for locals and conditions and keep the pool independent of digit generation.
- Test the boundaries on WasmGC and Linear, including wider property keys, negative zero and the general formatter. Compare affected Test262 results against main.
- Measure both backends at O4 on the full dynamic clsx and cookie drivers against main, the direct backend and V8. Check results outside the timed interval. Report module bytes separately.

## Result

The shared formatter emits a fixed sequence for each length from seven to ten. Each division uses the original uint32 and a constant power of ten. Subtracting ten times the preceding quotient yields one digit. The largest product is 4,294,967,290. All comparisons and divisions are unsigned. The fixed path stops at the existing flat string representation. A loop still handles shorter numbers because fixed sequences there slowed down Linear. The small index pool, property key helper and wider index loop retain their behaviour.

### Dynamic npm runs

Node 25.9.0, main `1085356046b1d`, 2026-12-26. The two drivers come from `scripts/generate-npm-compat-report.mjs`, including the index-dependent input and the original runtime seeds. Each comparison used two processes with opposite initial order and 12 timed batches per process after three warm batches. Rotate the four lanes in each process. Each batch ran 3,000,000 clsx calls or 180,000 cookie parses per lane. All checksums matched the identical JS driver under V8. The direct compiler used standalone with IR disabled. Times are medians, savings and relative speeds are medians of paired ratios. Some tests ran concurrently.

| Package | Backend | Main ns | PR ns | Paired time saved | Faster batches | V8 ns | PR speed vs V8 | Direct ns |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clsx | WasmGC | 78.47 | 76.39 | +2.25% | 19/24 | 26.19 | 0.342× | 307.98 |
| clsx | Linear | 73.16 | 72.31 | +1.22% | 15/24 | 25.39 | 0.355× | 296.80 |
| cookie | WasmGC | 1151.16 | 1168.87 | -0.58% | 10/24 | 364.96 | 0.307× | 2937.79 |
| cookie | Linear | 1195.97 | 1179.10 | +1.13% | 15/24 | 346.85 | 0.289× | 2794.68 |

Separate instrumented copies counted 2,000,000 visits per clsx batch and zero for cookie on each backend. The cookie change and the Linear clsx result are small relative to the scatter. The fixed sequences cost 647 bytes on WasmGC and 852 on Linear. The input driver does the integer formatting. These numbers include that work and do not imply that the library bodies themselves became faster.

### Costs outside the warm loop

Four interleaved builds per variant produced byte-identical copies of the corresponding measured artifacts. The module, initialization and first single operation columns use two process samples per variant. The empty call measures driver overhead separately. The optimized Wasm files include function names.

| Package | Backend | Build | Compiler ms | O4 ms | Module ms | Init ms | First call ms | Empty call µs | Bytes |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clsx | WasmGC | main | 572.9 | 208.6 | 0.368 | 0.128 | 0.482 | 2.042 | 68,651 |
| clsx | WasmGC | PR | 549.2 | 206.2 | 0.329 | 0.137 | 0.494 | 2.501 | 69,298 |
| clsx | Linear | main | 352.8 | 194.9 | 0.288 | 0.064 | 0.474 | 2.521 | 94,581 |
| clsx | Linear | PR | 354.1 | 196.2 | 0.251 | 0.054 | 0.489 | 2.958 | 95,433 |
| cookie | WasmGC | main | 437.1 | 222.4 | 0.456 | 0.278 | 1.435 | 1.958 | 74,519 |
| cookie | WasmGC | PR | 440.2 | 223.2 | 0.437 | 0.276 | 1.398 | 2.854 | 75,166 |
| cookie | Linear | main | 403.9 | 226.2 | 0.369 | 0.068 | 1.226 | 2.541 | 100,868 |
| cookie | Linear | PR | 404.3 | 227.1 | 0.380 | 0.079 | 1.172 | 3.146 | 101,720 |

### Checks

57 tests passed across the new digit boundaries, index key pool, numeric property access and strings built from pieces. The same 265 selected Test262 files passed on main and this change. 264 executed through standalone Prepared IR and one required a syntax error. The selection covers Number.prototype.toString, top-level String cases, property accessors and Object.hasOwn.
