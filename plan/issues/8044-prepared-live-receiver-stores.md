---
id: 8044
title: "Reuse guarded own-property lookups for writable receiver stores"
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
related: [7981, 7996, 8036]
assignee: "ttraenkler/codex"
---

# Reuse guarded own-property lookups for writable receiver stores

## Evidence

On 16 December 2026 an Acorn 8.16.0 self-parse on [PR 8123](https://github.com/loopdive/js2/pull/8123) made 176,077 calls to general Set. Even a method with a known property key and a previously read receiver had to search again to update a writable own data field. The isolated prototype reached 96,515 such stores per full parse. The application and its input stay unmodified.

## Implementation Plan

1. Share the saved-receiver prologue and literal-local discovery in `receiver-helper-sites.ts` with `receiver-layout.ts`. Preserve the existing read-side requirement that the receiver remain stable. For a store, require the same actual base and receiver loaded with no intervening effects.
2. Reserve an own-only slot in `receiver-helper-lookup.ts` for a key already selected by the read planner. Keep ordinary Get and inherited entries separate. In `receiver-writes.ts`, check the actual key, realm, object flags and current writable data descriptor after all operand effects. Resume the original Set with its four saved arguments exactly once on a miss.
3. Apply this only to a closed native projection after compact constructor binding. Reuse the existing descriptor masks, lookup code, slot invalidation and test helpers. Accept no new allowances, duplicated property semantics, application names or new calling convention. Register the module in the active WasmGC compiler inventory.
4. Test actual stores and fallback counts on mutation, reentry, exceptions, deleted properties, accessors and mismatched keys. Compare AST, API and token results before and after O4, JS-host binaries, scoped test262 receipts, and a complete warm parse including native V8 and direct Wasm controls. Record build, initialization, harness, cold time, retained heap and module size independently.

## Result

The optimized writer handled 96,515 of 96,981 attempted stores. The other 466 used the original Set with its evaluated arguments. Across one unmodified self-parse, general Set calls fell from 176,077 to 79,562 and own-property searches from 306,781 to 210,305. The counts come from separate instrumented binaries. O4 code size grew by 2,237 bytes. A second build after factoring out the prologue check and rechecking the literal at emission reproduced the exact raw and O4 artifacts.

Node 25.9.0, ARM64. Acorn 8.16.0 parsing its 230,975 bytes as an ECMAScript 2025 module. The baseline uses the compiler in [PR 8123](https://github.com/loopdive/js2/pull/8123), O4 hash prefix `07314242fead`. This change produces `1d4ea54ab3a9`. The two experimental variants additionally tested passing the receiver's layout through guarded method calls. Only the stores variant is included in this change.

| Build | Compiler s | O4 s | Harness ms | Read + hash ms | Load ms | Init ms | First ms | Warm ms | CPU ms | Wasm bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Base | 30.53 | 30.34 | 31.614 | 3.722 | 9.611 | 21.214 | 103.849 | 26.825 | 26.831 | 2,877,833 |
| Identical base | – | – | 31.728 | 1.472 | 9.586 | 21.145 | 103.951 | 26.719 | 26.709 | 2,877,833 |
| Stores | 32.27 | 34.71 | 31.970 | 5.920 | 9.542 | 20.910 | 102.894 | 26.474 | 26.481 | 2,880,070 |
| Forwarding | 30.77 | 28.03 | 31.611 | 6.089 | 9.582 | 21.248 | 116.499 | 26.782 | 26.785 | 2,889,849 |
| Both | 29.77 | 27.69 | 31.832 | 5.069 | 9.660 | 21.051 | 115.815 | 26.544 | 26.532 | 2,892,086 |
| Historical direct | – | – | 31.580 | 7.444 | 6.914 | 23.559 | 258.087 | 70.309 | 70.001 | 2,925,509 |
| Native V8 | – | – | 31.579 | 1.652 | 2.171 | 0.053 | 16.589 | 3.907 | 3.909 | – |

Build times are single observations at different loads. Binaryen omitted its unsupported flatten pass for standardized `try_table`. Load includes Wasm module compilation or JavaScript source loading. Separate probes estimated 10.96 MB allocated per parse and 6.28 MB retained per AST on both base and stores. V8 used 5.61 MB and 3.75 MB. Direct Wasm allocated 23.66 MB with no retained-size estimate.

Each of 14 process groups rotated the order with direction reversed in alternate groups. Each lane warmed up 20 times and ran 15 paired blocks of two full parses, for 420 timed parses. We compared each block with the mean of the identical base pair and took the median within and across groups.

- Stores reduced paired warm time by 1.13% with 12 wins in 14 groups. Central order statistics span −1.90% to −0.24%. The controls differed by −0.12% and the paired first-parse change was +0.09%. Throughput is 0.148× V8.
- Forwarding alone showed no reliable warm gain and slowed the first parse by 12.00% with zero wins. Both together reduced paired warm time by 1.22% but increased first-parse time by 11.48%. The incremental warm interval against stores spans −1.94% to +1.52%. Keep forwarding separate until the adapter and cold costs are addressed.

## Validation

- The mutation test compares 13 cases to native JavaScript in fresh realms. The control completes four direct stores and zero fallbacks. Each of nine mutation cases needs exactly one additional ordinary Set. Forcing a key mismatch causes four fallbacks and no direct stores.
- A separate prototype-swap probe traps in `Object.setPrototypeOf` on all four compiler variants before the write resumes. This is the existing realm gap described by [plan 8005](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8005-prepared-reflect-members). The passing test mutates the prototype's descriptor during RHS evaluation and checks the newly inherited setter runs exactly once. Actual prototype replacement remains unsupported.
- Both raw and O4 matched 23 full ASTs and two API cases. Each module has zero imports. The compiler reported no aborted bodies.
- Both token streams matched all 41,890 expected tokens on each of raw and O4. The tokenizer and parser oracles each rejected all four deliberate corruptions.
- All 826 selected test262 receipts matched the base file by file on verdict, test reachability, path verification and diagnostic. Both runs reported 545 passes (441 verified), 182 compile errors and 99 runtime failures. Both runners exited with status 1. No verified case changed binary length. These are scoped preservation results, not an edition score.
- The JS environment matched all 15 binary hashes and 11 refusals. Type checking and the compiler inventory check passed. The advisory retirement report still lists two nonliteral dynamic imports in the optimizer and platform adapter.
