---
id: 7997
title: "Share validated data fields across Prepared reads of the same owner"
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
related: [7981, 7983, 7984, 7995, 7996]
assignee: "ttraenkler/codex"
---

# Reuse a proven own field without freezing its value

## Evidence

On 2026-12-15 the standalone Acorn 8.16.0 self-parse with the [helper layout change](https://github.com/loopdive/js2/pull/8063) still entered the fused reader 1,647,737 times. Two objects accounted for 422,984 and 349,668 reads. A fresh emission matched the original raw binary and the instrumented build passed all 23 AST and both API cases. A hash-derived first bucket would hit 842,979 reads. The existing mutable hint already hits 1,143,965, and trying both adds only 209. Optimizing the hash again would leave the repeated work around those reads.

The integrated optimized module on main e6a7249495d4 plus the helper change spent 14.23% of 16,933 CPU samples in the reader itself and 24.64% including its callees. These are inclusive and exclusive views of the same work. They do not predict the speedup.

## Implementation Plan

1. Trace the physical receiver definitions and immutable literal keys that feed actual remaining reads. Reuse the closed-module checks and structural writer audit in `src/backend/wasmgc/program/receiver-layout.ts`. Choose a bounded representation for stable owners in an adjacent module, using observed reach to choose between local reuse and direct fields attached to a proven owner. Do not retain arbitrary user graphs in a global cache. Never match source names, key spellings or benchmark inputs.
2. On the first eligible read validate an own data cell against the actual receiver and key. For repeated reads reuse only the proof that remains valid. Read the value live. Handle growth, deletion, reinsertion, descriptor changes, reentrant mutation and replacement of a receiver. A miss or unsupported representation must resume the original operation once, with its receiver, key and diagnostics. Keep lazy compact objects lazy. Reject unsupported module shapes before rewriting.
3. Exercise hits, invalidations and ordinary continuations in compiled fixtures, including inherited accessors, abrupt completion and a new receiver at the same site. Verify the default standalone projection and unchanged JS environment. Check targeted test262 verdicts across affected editions and use the queue for the full differential.
4. Compare the combined compiler to the same base, a duplicate control, V8 and the direct path on unchanged Acorn. Check AST, token and API equivalence before timing. Report compiler, module, initialization, harness, cold and warm times and artifact size separately. Evaluate the proof as a building block as well as an isolated speed change. Document coverage and costs even if the change is below timing noise.

## Implementation Summary

The closed Prepared WasmGC projection now shares an own-data cell between reads from the same private global and immutable key across functions. The compiler traces the operand back through a saved local and intervening argument loads in one straight-line sequence. Calls, assignments and control flow end the proof. Imported and exported bindings are excluded. Every global assignment clears that binding's entire range. The binder can only publish a successful own lookup before entering user code. A getter that replaces the binding and reenters the same reader cannot put the old result back into the vector.

The new pass shares the existing descriptor check, sentinel, field load and miss machinery with method receivers. Property growth preserves the cell, deletion clears its references and sets a tombstone, and an accessor conversion changes the flags. A hit reloads the value. The module binder does not follow a prototype or materialize an inline record. All unsupported cases resume the original Get, including its original diagnostic and receiver. There is no global reference to an evaluated receiver.

The pass inherits the receiver specialization gate (at least 128 distinct Set keys, eight eligible method reads, certified structural writers). It requires eight read sites per global and bounds the shared vector at 384 entries per module. Programs using only global objects can still miss the optimization. Extending it to arbitrary parent fields requires a separate lifetime and invalidation proof.

### What the change removes

On the isolated build (raw SHA-256 `5c4b6bc3fd69…`), 434 static sites share 102 descriptors across seven roots. Re-emission was byte-identical before instrumentation. The instrumented binary passed all 23 ASTs and both APIs. The second self-parse had 435,131 direct hits in 439,430 attempts (99.02%). All 4,299 other attempts took the ordinary continuation. The fused reader ran 1,212,606 times instead of 1,647,737 (26.41% fewer). These are counts, not time estimates. Of the direct hits, 284,869 feed strict comparisons between two objects in this workload. A future consumer must still guard object identity and preserve primitive equality.

### Full parse measurements

Acorn 8.16.0 parsed its unchanged source with ECMAScript 2025 module options on 2026-12-15. All four standalone variants used the required whole-program Prepared path. Each run comprised six process groups, alternating order, 20 warmups per lane and 15 paired blocks with two samples per lane. The second run changed the starting order. A duplicate of the original baseline measured noise. Raw and optimized builds matched 23 ASTs and two public APIs, with no imports and no raw abort bodies. The same Binaryen O4 sequence omitted the unsupported flatten pass for try_table for every IR build.

| Variant | Harness | Module | Init | Cold | Warm A | Warm B | Warm CPU A | Warm CPU B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Base e6a7249495d4 | 31.059 | 9.403 | 21.048 | 131.843 | 39.261 | 39.227 | 39.268 | 39.234 |
| Duplicate base | 31.700 | 9.440 | 20.960 | 128.835 | 39.111 | 38.876 | 39.121 | 38.884 |
| Helper layouts on main c44cbb9c4166 | 32.341 | 9.495 | 21.051 | 131.592 | 38.443 | 38.687 | 38.451 | 38.694 |
| Module fields only | 32.014 | 9.515 | 21.020 | 128.927 | 38.686 | 38.720 | 38.696 | 38.716 |
| Both | 31.405 | 9.475 | 21.080 | 131.335 | 37.659 | 38.237 | 37.667 | 38.243 |
| Historical direct Wasm | 31.708 | 7.006 | 23.455 | 257.349 | 69.752 | 70.176 | 69.614 | 69.973 |
| Native JS on V8 | 31.466 | 2.235 | 0.053 | 16.780 | 3.922 | 3.971 | 3.914 | 3.973 |

Times above are in milliseconds. Startup columns use run A. The historical direct artifact was not recompiled. The compiler timings below are single builds, in seconds, and exclude harness execution.

| Variant | Prepared | Binaryen | Raw bytes | O4 bytes | O4 SHA-256 prefix |
| --- | ---: | ---: | ---: | ---: | --- |
| Base | 30.85 | 33.77 | 2,991,438 | 2,945,531 | ac41192811c4 |
| Helper layouts | 30.74 | 30.93 | 2,992,185 | 2,946,084 | 59f453251693 |
| Module fields | 31.77 | 32.25 | 3,007,357 | 2,960,898 | ad9ab261999f |
| Both | 31.12 | 31.25 | 3,008,104 | 2,961,451 | 50f04bcf4309 |

The additional 15,367 optimized bytes and 102 shared slots are costs. The new slots are per module, not per AST node. No heap saving is claimed here.

The median paired wall changes against the mean of the two identical baseline lanes were −1.19% and −0.57% for fields alone, −2.25% and −1.49% for helpers alone and −3.27% and −2.28% for both. The duplicate itself differed from the original by −1.02% and −0.84%. The small isolated field effect is near this noise. Directly comparing both to the helper change on main reduced paired time by 1.85% and 1.30%, faster in 11 of the 12 process groups. Both beat the original baseline in all 12 groups. This is a combined gain, with no claim of a superadditive interaction. V8 still runs roughly 9.6 times as fast on this benchmark.

### Correctness and review

All 19 targeted tests in seven files passed. The fixture matches Node through alias writes, growth, deletion, reinsertion, prototype access, own shadowing, getter reentry, exceptions, independent global ranges with a shared key and compact object enumeration. An instrumented clone confirms actual hits and fallback. It also checks that a compact allocation stays lazy until enumeration. The independent static review found no blocking issue. Its two test suggestions are covered.

For both fields alone and the combination, the raw and O4 token runs compare parser and tokenizer output separately against native Acorn. Each stream has 41,890 entries and four mutated negative controls. All entries matched, and all four mutations were rejected in each stream. The 15-file standalone test262 check against c44cbb9c4166 spans ES3, ES5, ES2015, ES2022 and ES2025. All 18 emitted artifact hashes matched with 13 passes and two unchanged compile errors (Reflect.ownKeys and Set.prototype.union). The host comparison matched six ordinary and two admitted Prepared binaries byte for byte with four identical Prepared refusals. These are targeted checks. The merge queue runs the edition gate.

The boundary inventory passed. Both the exact main snapshot and the candidate have four unresolved dynamic import targets and the same 16,236 existing forbidden edges. Comparing by source, target, kind and policy (ignoring line shifts and normalizing paths) found no additions. Full architecture closure remains incomplete. The dead-export check passes preservation only, with the existing nonliteral imports in optimize.ts and platform-capability-adapter.ts.
