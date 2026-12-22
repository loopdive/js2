---
id: 8422
title: "Omit unused closure arguments after a proven Prepared method guard"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8418, 8362, 7682]
assignee: "ttraenkler/codex"
---

## Evidence

On 22 December 2026 a fresh build of [#8444](https://github.com/loopdive/js2/pull/8444) at f318249fbf501 reproduced the earlier Acorn binary byte for byte. Of 790,087 casts to the closure carrier per self-parse, the prototype removed 387,275. TurboFan already emits identical code for several hot callers. Measure complete parses to account for the difference between Wasm operations and machine instructions.

## Implementation Plan

Use the existing private method guard and the canonical type identities in `src/backend/wasmgc/program/method-subtypes.ts`. On the hit edge, prove that the method local still denotes the checked object, the cast can never fail, and the direct callee never reads its nullable environment parameter. Pass a typed null in that position. Leave the original method, receiver and argument evaluation intact everywhere else. A nontrivial argument expression, ambiguous stack position or live capture keeps the original cast.

Quality requires a single proof next to the existing guard rewrite, no new pass, no cache retaining JavaScript closures, no second type interner and no program-specific selection. Cover aliases, live environments, changed locals, mismatched signatures, nested reads and miss behavior. Require a smaller module with matching ASTs, tokens, API calls and mutations. Compare warm parses against two identical controls, V8 and direct Wasm. Keep compile, start-up and runtime costs separate.

## Result on 22 December 2026

The guard proves the cast on the hit edge. The new check also requires the same local, simple pushes, exact arity, a nullable environment of the canonical carrier type and no read of parameter zero anywhere in the target. No global keeps the closure alive. The fallback retains the original callee and evaluation order.

On Node 25.9.0 ARM64, Acorn 8.16.0 parsed its unchanged ECMAScript 2025 module. The standalone Prepared builds had zero imports and used runtime UTF-16 input. Direct Wasm embedded the same input. Six process groups used 48 warmups and 33 rotating blocks of two full parses per lane, with three groups in each direction. All times are milliseconds. Compiler and O4 times are single runs with concurrent jobs.

| Variant | Compiler | O4 | Module or import | Init | Input | Harness | Cold | Warm | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| #8444 | 52701 | 48288 | 7.08 | 16.54 | 9.48 | 25.66 | 78.90 | 8.778 | 2192513 |
| Identical control | — | — | 6.98 | 16.77 | 9.65 | 26.49 | 75.07 | 8.645 | 2192513 |
| Unused environment | 42673 | 56690 | 6.99 | 16.26 | 9.82 | 26.00 | 79.68 | 8.593 | 2190444 |
| Direct Wasm | — | — | 7.63 | 26.73 | embedded | 25.06 | 289.23 | 78.128 | 2925509 |
| V8 | — | — | 2.37 | included | included | 26.46 | 19.34 | 4.288 | — |

The paired warm time fell 1.45% against the two controls and reached 0.4944× V8. The 436 changed sites avoided 387,275 casts per parse and saved 2,069 module bytes. Across 233 matching TurboFan functions instruction bytes grew from 2,165,568 to 2,176,520. The hot scanner stayed at 17,264 bytes. The separate cache experiment added lifetime risks with little incremental benefit and was excluded.

All 23 ASTs, 41,890 tokens, two API cases and three input switches matched. Four extra mutation cases covered getters, distinct captures, exceptions with restoration and overrides. The final compiler reproduced the measured raw module SHA-256 `b929b91194faef1ce06ea40836d8aaa11bf647b9ce3db9818b8763370dc994e7`. All 18 focused tests passed. The same 46 of 47 standalone IR Test262 push/pop cases passed on both branches. The existing failure was `push/throws-with-string-receiver.js`. This subset does not establish a full edition score.
