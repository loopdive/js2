---
id: 7984
title: "Share Prepared property-read provenance across numeric and builtin identity checks"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: critical
horizon: l
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7683, 7791, 7981, 7983]
assignee: "ttraenkler/codex"
---

# Receiver paths across the scanner, grammar and object constructors

On 2026-12-15 main `e631b1700b22` plus the receiver-layout change at `998486363604` used 37.706 ms of warm thread CPU on the pinned Prepared Standalone self-parse, compared with 4.399 ms for native JS and 70.386 ms for historical direct Wasm in the same six rotations. Each layout applies only to the saved method receiver. Measured origins of 1,598,875 other literal reads include 422,984 reads from copies of a global catalogue, 349,661 from an options read and 185,335 from a token type read. These counts describe the ceiling for coverage. They do not predict elapsed time.

## Initial exploration plan

1. In `src/backend/wasmgc/program/receiver-paths.ts`, collect stable sources of literal reads and their uses. Recover aliases and actual definition sites, including stored arguments, without treating a global name or a key profile as a proof of identity. Bound the analysis and fall back on ambiguous writes, control flow and calls. The real scanner bypasses the generic readToken body in the self-parse. Use the actual token region and recursive grammar call graph.
2. In `src/backend/wasmgc/program/receiver-layout.ts` and `src/backend/wasmgc/program/receiver-layout-bodies.ts`, specialize eligible ordinary record sources and resolve a live view once per stable operand. Reuse the same key-to-slot plan, mutation invalidation and original diagnostic continuation. Guard the evaluated object, never reload an assignable binding. No cached value, getter or method crosses an effect without a separate type or target proof.
3. In `tests/issue-7984-receiver-paths.test.ts`, verify the generic and specialized paths on unrelated names and inputs. Exercise recursion, mutable aliases, global replacement, getter reentry, shadowing, deletion and insertion, table growth and profiled reads. Verify a real hit, continued use after mutations and the JS environment boundary.
4. Use the full paired protocol with historical direct, V8 and duplicate controls. Check the actual machine code and inclusive CPU across call chains, memory, module size, 23 ASTs, the token stream, APIs, mutations and affected editions. Retain the change only if the evidence supports it. Session C owns common type and callee proofs as [agreed](https://github.com/loopdive/js2/pull/7526#issuecomment-7738602879).

## Implementation Summary

The first production consumer shares the existing numeric property analysis with a comparison against a registered built-in. The result can feed a later typed call or inline check. It requires no additional scan of the program and adds no object slots. The left operand is the already evaluated property result. Its provenance limits the cost of the optimization and proves no type. The right operand must be the immediate result of the realm's authenticated, zero-argument singleton getter. A normal return from it is a nonnull function object, so the comparison only needs an equality-reference check on the left and reference identity. Both evaluations, initialization, thrown exceptions, aliasing and replacement methods remain observable.

The earlier unrestricted factory layout and the two-object dispatch were separate experiments. The large layout could allocate 384 references for an unrelated literal. On the narrowed record build the extra two-object test gave −0.26% paired wall and +0.05% paired CPU relative to compact records alone. The common analysis is retained. The generic comparison remains in place wherever the right operand is uncertain. In a separate positive control the new comparison accepted built-in aliases and rejected replacements, and 128 of 128 unrelated factory objects stayed ordinary.

The implementation does not freeze a catalogue or deduce a type from a key. The remaining cross-call facts and frozen bindings are [coordinated with Session C](https://github.com/loopdive/js2/pull/7526#issuecomment-7741186539). The getter and inlining consumers can share an explicit callee identity once the program analysis supplies it.

### Factorial comparison on 2026-12-15

Same unmodified Acorn 8.16.0 module, SHA-256 prefix `efb0124a960b`, same driver `f2e0fb53c72a`, and Node 25.9.0. All four raw and optimized binaries passed all 23 ASTs and both APIs with zero imports and no abort bodies in the required compile. All O4 builds used the same Binaryen pass set without the unsupported try_table flatten pass. The raw candidate contains 320 calls to the private comparison, and the O4 module has no remaining calls to that helper. These are static counts.

The first run used six forward/reverse groups, twenty warm-ups and fifteen blocks of two per lane with a duplicate reference. The second run changed the order of the seven lanes and used the same hashes. Wall columns are the median of the process medians, in milliseconds. The paired percentage compares lanes within each block before taking group medians.

| Warm self-parse | First run | Reordered run |
| --- | ---: | ---: |
| Main | 41.146 | 41.441 |
| Same main, duplicate | 40.872 | 40.974 |
| Identity only | 41.114 | 41.181 |
| Compact only | 39.643 | 39.635 |
| Combined | 39.129 | 39.283 |
| Historical direct | 67.599 | 69.773 |
| Native V8 | 4.296 | 3.855 |

Relative to the mean of the two main controls, paired wall times changed by +0.03% and −0.30% for identity alone, −3.84% and −4.49% for compact alone, and −5.60% and −5.40% in combination. Against compact alone, adding identity reduced the paired median by 1.23% and 1.11% across the two runs (11 of 12 groups faster). Paired thread CPU fell by 1.24% and 1.12%. The duplicate controls differed by 0.52% and 1.13% in wall time. This supports retaining the shared analysis but does not establish a causal interaction or a reliable independent speedup. The combined build reached 0.110× and 0.098× native throughput.

The table below gives the build and startup phases separately. Compile and O4 times are single runs on a shared machine, in seconds. Other times are medians in milliseconds for the first set of groups. Historical direct Wasm was reused.

| Build | Source | O4 | Harness startup | Module load or compile | Init | Cold parse | Warm thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 55.20 | 37.80 | 29.511 | 8.859 | 19.989 | 123.754 | 41.087 | 2,933,354 |
| Identity | 35.66 | 33.26 | 29.655 | 9.023 | 20.011 | 123.340 | 41.065 | 2,939,401 |
| Compact | 34.14 | 37.09 | 29.203 | 8.951 | 20.015 | 120.126 | 39.647 | 2,939,242 |
| Combined | 31.11 | 29.92 | 29.651 | 9.004 | 20.162 | 121.006 | 39.133 | 2,945,289 |
| Historical direct | — | — | 29.298 | 6.693 | 22.568 | 236.138 | 67.426 | 2,925,509 |
| Native V8 | — | — | 29.894 | 2.095 | 0.051 | 16.259 | 4.251 | — |

The first run retained 16,764,429 bytes per saved tree on main and on identity alone. Both compact variants retained 8,823,821 bytes. Total allocated bytes per parse were 24,844,764 on main, 24,841,011 on identity, 14,060,241 on compact and 14,056,515 combined. These are independent heap measurements in fresh processes. The identity change costs 6,047 module bytes after O4.

### Validation and remaining work

The independent token driver checked 41,890 entries in each of the parser and tokenizer streams for each raw and O4 identity and combined build. Each stream rejected four deliberate mutations. Focused cases cover builtin aliases, overridden methods, null, accessor reentry, changed shapes, primitive values, profiling and the host boundary.

The 15-file standalone test262 check covers ES3, ES5, ES2015, ES2022 and ES2025. All 13 successes and the two prior compile errors (Reflect.ownKeys and Set.prototype.union) were unchanged. Fourteen of 18 standalone emissions changed digest. Source identities, verified paths, verdicts and refusal diagnostics matched. Six ordinary JS-host compilations and the two admitted Prepared host compilations matched byte for byte. Four Prepared host refusals were identical. This was a targeted check. Full edition validation remains with CI.

The reusable operand analysis and its first additional consumer are complete. Cross-call layout proofs need the closed-constructor, field-kind and effect analysis [agreed with Session C](https://github.com/loopdive/js2/pull/7526#issuecomment-7741728908). The identity rewrite alone does not provide those proofs. A separate layout consumer must distinguish a field that is present with value undefined from an absent field and preserve prototype and accessor semantics.
