---
id: 8003
title: "Reuse resolved property storage for ordinary Prepared reads and writes"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7350, 7561, 7739, 8000, 8001]
assignee: "ttraenkler/codex"
---

# Reuse resolved storage across ordinary property operations

## Evidence

On 2026-12-15 the standalone Acorn 8.16.0 self-parse on main `d8b66499029c` plus #8000 and #8001 (O4 SHA-256 prefix `58cbd323adf6`) called the realm's own-property lookup 221,993 times. Of these, 115,462 came from prototype lookup and 97,967 from property assignment. Both callers already know the storage. The optimized Wasm still called the bag resolver 267,841 times inside own-property lookup. Each resolution called the closure matcher. A String wrapper anywhere in the program sent every resolved object through this path.

## Implementation Plan

1. In `src/runtime/wasmgc/values/builtin-function-property-bodies.ts`, reuse the object already proved by `buildBuiltinFunctionLookup` or returned by the bag resolver in `buildSourceObjectSetDefinition`. Keep the catalog path for identity-only storage and the exotic path for actual String wrappers. Retain the full lookup when the wrapper type is unknown. Share the storage operand contract with `source-object-bodies.ts`. Preserve lookup order and the actual receiver on accessors.
2. Exercise String indices, named aborts, ordinary data, closure properties and setters with the same dynamic read and write sites. Include a control that can detect loss of the ordinary dispatch. Verify the positive control against the previous source.
3. Rebuild the unmodified Acorn self-parse with required Prepared Standalone, validate the AST corpus, API, tokens and mutation controls, and compare scoped test262 verdicts and JS-host bytes. Count calls on diagnostic copies independently of timing.
4. Measure the warm parse against an identical control and a duplicate in paired rotated groups including direct Wasm and native V8. Record compilation, optimization, module load, initialization, harness, cold parse and size separately. Require no lost ordinary lookups and a measured reduction in redundant resolution.

## Implementation Summary

Both property lookup and assignment now share the storage lookup contract. The String virtual descriptor helper can be present without forcing every ordinary property access through it. A marked object or an actual String wrapper keeps the complete lookup, as does a configuration with no known wrapper type. The path without virtual String descriptors is unchanged. The direct branch still reads the current property table. It retains no descriptor, slot or user value across a call.

### What changed in the generated program

The optimized module formerly called the closure matcher via the bag resolver even when lookup had already proved the object type or assignment had just resolved the bag. Separate diagnostic copies counted entries and call edges for four complete parses. The last three parses produced identical counts, with 422 top-level nodes each. The timing runs used the original uninstrumented binaries.

| Calls per parse | #8000 + #8001 | Including #8003 |
| --- | ---: | ---: |
| Realm own-property lookup | 221,993 | 59,740 |
| Assignment to realm own-property lookup | 97,967 | 0 |
| Own-property lookup to bag resolver | 267,841 | 62,082 |
| Bag resolver to closure matcher | 408,857 | 203,098 |
| Virtual String descriptor helper | 23,068 | 1,315 |
| Ordinary property search | 1,012,421 | 1,012,421 |

The extra walk disappeared on eligible paths. The million ordinary searches remain a separate cost. Counts are nested and cannot be added as independent savings.

### Full self-parse on 2026-12-15

All comparisons use `d8b66499029c` (includes #7999) plus the indicated changes. Unmodified Acorn 8.16.0 parsed its own 230,975-byte ES module with ECMAScript 2025 semantics on Node 25.9.0 arm64. The reference is native JavaScript on V8. The direct path uses an archived zero-import module. The Prepared path requires standalone WasmGC, no abort bodies and zero imports. After review both final compiler configurations reproduced the measured input Wasm byte for byte.

Six rotated forward and reverse groups of `tests/dogfood/acorn-prepared-paired.mjs` used 20 warmups and 15 paired blocks of two full parses per process. The table shows group medians in milliseconds except the two build columns, which are single observations in seconds. Harness is process start. Load is Wasm module compilation or JS import. Initialization includes module start-up. Warm timing excludes those stages and the first parse. O4 excludes the unsupported Binaryen flatten pass for try_table.

| Variant | Compiler s | O4 s | Harness | Load | Init | Cold | Warm | Thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 30.81 | 31.29 | 31.45 | 9.25 | 20.84 | 122.94 | 37.76 | 37.77 | 2,959,468 |
| Duplicate | same | same | 31.37 | 9.28 | 20.75 | 123.87 | 37.80 | 37.81 | 2,959,468 |
| Only #8003 | 31.65 | 31.16 | 31.73 | 9.39 | 20.72 | 126.84 | 36.10 | 36.11 | 2,959,552 |
| #8000 + #8001 | 36.03 | 31.99 | 31.27 | 9.77 | 21.87 | 130.14 | 35.53 | 35.53 | 2,993,558 |
| All three | 32.44 | 32.62 | 31.11 | 9.62 | 21.34 | 124.64 | 34.66 | 34.67 | 2,993,642 |
| Old direct | — | — | 30.82 | 6.82 | 23.32 | 249.66 | 69.12 | 68.97 | 2,925,509 |
| Native JS | — | — | 31.84 | 2.18 | 0.05 | 16.69 | 3.88 | 3.88 | — |

SHA-256 prefixes in table order are `2256755851ac`, `2256755851ac`, `c026617b7dda`, `58cbd323adf6`, `25b0845c1f9c`, `61ca065345a7`, `efb0124a960b`. The last digest identifies the Acorn source.

Within each block, the two identical controls were averaged before computing a paired change. The group median for #8003 alone was −4.55% in warm wall time. The previous pair was −6.09% together. All three reached −8.52% in warm wall time and −8.59% in thread CPU. The duplicate-control difference was −0.29%. When compared directly with the previous pair, #8003 saved an additional 2.24% wall and 2.27% CPU, with faster results in all six groups. The effects overlap. The combined build reached 0.112× native V8 throughput and 1.99× the old direct path.

O4 grew by 84 bytes for #8003 alone and 34,174 bytes for all three changes. In three separate rotating heap trials with exposed GC, median retained bytes per live tree fell from 8,823,821 to 6,745,869 (−23.55%). Allocated bytes per parse fell from 14,060,441 to 11,418,865 (−18.79%). The corresponding native JS figures were 3,726,296 and 5,869,114 bytes. The earlier isolated comparison traced the retained-memory saving to the shared key representation in #8000. These figures describe the V8 heap. Peak process memory was outside this measurement.

### Correctness

- The emitted-module test counts both sides of the actual read and write decisions. The prior source ran the fixture but failed the positive control with zero direct reads. The candidate exercised all four arms. It covers virtual indices, shadowing, closure properties, deletion and an inherited setter. A second test checks the named abort for an unmodelled RegExp prototype property.
- Both the isolated and combined changes passed all 23 exact AST cases and both public API cases before and after O4. The combination matched all 41,890 tokens in both streams, including EOF. Both streams rejected four deliberate mutations each before and after O4.
- The scoped standalone test262 comparison matched each of 60 verdicts and error signatures on ES3, ES5, ES2015, ES2022 and ES2025. All 54 passes had verified IR execution. Four existing compile errors and two existing execution failures remained. Six ordinary JS-host outputs and two admitted Prepared host outputs were byte-identical. Four host refusals matched.
- The second review flagged a potential change for constructor bags in programs without String wrappers. The final patch preserves the old selection in that configuration. The two counter branches are checked for writes as well as reads.
