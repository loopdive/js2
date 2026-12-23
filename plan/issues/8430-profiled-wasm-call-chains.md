---
id: 8430
title: "Expand hot direct call chains in profiled standalone WasmGC"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8428, 8422, 8351]
assignee: "ttraenkler/codex"
---

# Preserve call-site information through the last Wasm optimization round

## Evidence

On 22 December 2026 a standalone Prepared experiment on the Acorn stack
(cc34345b57be9 and 6f96bd224be66) reduced the direct Wasm calls in one
warm Acorn 8.16.0 self-parse from 2,203,181 to 765,569. Dynamic struct
reads stayed at 16,015,670. A separate TurboFan trace already inlined
sites representing 1,051,835 calls when compiling their enclosing functions.
Inlining alone reduced paired warm time by 4.08% in six groups but raised
first parse from 78 to 122 ms. With cold splitting in a separate nine-way
experiment the chain took 69.26 ms cold and 8.28 ms warm versus 76.04 and
8.48 ms in the control. This grew the Wasm by 173,679 bytes. These are
experiments on the stack, not main or estimates of further gains.

## Implementation Plan

- Extend the opt-in named branch profile in src/emit/branch-hints.ts.
  Collect hot direct sites with the existing isolated training counter
  machinery in tests/dogfood/wasmgc-cold-if.ts on two independent inputs.
  Apply the same deterministic expansion before training branch directions
  and before applying them. Keep unprofiled builds unchanged.
- In src/emit/hot-calls.ts use codeImmediates and the existing binary type
  reader in src/emit/cold-arm-types.ts. Reuse WasmEncoder and avoid another
  opcode or type decoder. Validate candidates against the current module.
  Profile inputs guide profitability only. Bound depth and total growth,
  stop when a target is already on the expansion path and skip unsupported
  control flow and offset metadata.
- Preserve argument evaluation order and types. Use fresh locals with
  per-invocation defaults and a typed exit for all returns, including
  multiple values. Never duplicate observable effects. Preserve every
  dynamically reachable fallback. Validate the output before use.
- Test effect order, repeated execution, nested returns, multi-value results,
  recursion, unsupported calls and stale profiles. Verify all corpus ASTs,
  tokens, public APIs and input switches. Compare with and without splitting
  under identical inputs. Report size, first and warm parse separately.

## Result on 2026-12-22

Implemented opt-in direct call expansion on the standalone Prepared stack
above 6f96bd224be66. Run the existing external branch profile generator with
`--inline-hot` and optionally `--outline-cold`. The two independent training
inputs were esbuild and Axios. The combined profile selected 740 call sites.
The profile has no authority over correctness or branch reachability.

Node 25.9.0 arm64, unchanged Acorn 8.16.0 parsing its 230,975-byte source as
an ECMAScript 2025 module. Six rotated groups, nine lanes including three
exploratory controls, 48 warmups and 36 blocks of two full parses per lane
per group. All times below are milliseconds. The historical direct artifact
embeds its input. V8 initialization is included in loading the JS.

| Variant | Read/hash | Module | Init | Input | Harness | First | Warm | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Hints | 1.513 | 6.855 | 16.442 | 8.703 | 25.115 | 82.015 | 8.5472 | 2,190,444 |
| Identical control | 1.487 | 6.903 | 16.291 | 9.375 | 25.489 | 80.669 | 8.5562 | 2,190,444 |
| Inline | 1.601 | 7.354 | 19.197 | 9.607 | 25.026 | 121.569 | 8.2806 | 2,444,164 |
| Outline | 1.471 | 6.913 | 16.352 | 8.688 | 25.410 | 49.912 | 8.5250 | 2,145,371 |
| Both | 1.599 | 7.352 | 19.028 | 9.084 | 26.602 | 68.924 | 8.1329 | 2,368,129 |
| Historical direct | 1.810 | 7.576 | 26.077 | embedded | 25.109 | 285.648 | 75.8686 | 2,925,509 |
| Native JS | 0.552 | 2.349 | included | — | 26.302 | 18.632 | 4.1524 | — |

The combined result beat the midpoint of the duplicate controls in all six
groups, with 4.76% lower paired warm time and 0.513× native V8 throughput.
It adds 177,685 bytes over hints alone. Inlining alone increases first-parse
latency. Keep both switches independent. These are measurements on the
dependency stack. The shared input took 42.673 s to compile and 56.690 s
for O4 with the unsupported flatten passes omitted across all IR lanes.
Combined training took another 758 ms and final application took 264 ms.

SHA-256 of hints alone was
`a9ba2bb174c6cd145cd3b87699d342fa81a4900ca02306338de8fc83da673fb8`
and of the combined module was
`f4f26394f5cf110c4d5ad5e7417ba47076196351f9442915a6a4a4961b00d6c1`.
After review the four profile variants reproduced byte for byte.

43 tests passed across the inliner, cold arms, training and integration.
Both new variants agreed on 23 ASTs, 41,890 tokens, two API cases and
three input switches without imports. A separate recompiled module passed
four mutation cases covering repeated reads, wrapper replacement, throwing
and restoration, and shadowing. No local Test262 run.
