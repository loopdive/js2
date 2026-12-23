---
id: 8461
title: "Carry checked receiver types across profiled WasmGC branches"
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
related: [8430, 8452]
assignee: "ttraenkler/codex"
---

# Carry checked receiver types across profiled WasmGC branches

## Evidence

On 22 December 2026 an experiment on 5cd51cfce41b9 counted 1,025,162
object tests per complete warm Acorn parse. At 43 sites a successful type
check could supply the following cast directly. With 88 further boolean
tests the same prototype won 12 of 12 paired groups across two series
(2.92% and 2.23% median time reduction). Changing the allocation type of
base objects alone cost 5.22%. Keep all allocations and layouts unchanged.

## Implementation Plan

- Extend the existing type decoder in src/wasm/cold-arm-types.ts to expose
  final struct descendants. Share the validated code-section writer with
  hot-calls.ts. Match a test of a local and an optional checked cast in
  typed-branches.ts using decoded instruction boundaries.
- Add optional site preferences to the existing branch profile. Train on
  both independent inputs in tests/dogfood/wasmgc-cold-if.ts using the
  existing two-lane counter mechanism, after hot calls and before cold arm
  selection. Recompute the subtype relation and guards on the actual binary.
- On a hit, branch with the typed value. On a miss, try the original type,
  then take the original failure edge. Preserve tee assignments and guards.
  Never introduce assumptions about JS objects or their property tables.
- Require byte preservation when disabled, bounded growth, no duplicate
  binary decoder, metadata vetoes and tests for unrelated, sibling, null
  and base values, mutation, branch depth and forged profiles. Run the
  23 ASTs, token, API, input replacement and mutation checks before the
  balanced whole-parser comparison against two controls, V8 and direct Wasm.

## Result

Added opt-in `--typed-branches` to external branch training. Train after hot
call expansion and before outlining. Require at least 50 hits and 98% of
warm observations on each of two independent inputs. The target module
supplies all type relations, control instructions and label depths. Each
successful cast reuses the value through a single-result block. No type
index changes. A validation failure retries with boolean tests alone.
Label-name metadata vetoes code changes.

### Held-out self-parse on 22 December 2026

Node 25.9.0, unchanged Acorn 8.16.0, ECMAScript 2025 module. Reused the
named O4 input from 5cd51cfce41b9 (SHA-256
`a1e0b4ec2bc5a1ffcc514647dc1b2252846e4f4940ba8b511e485e20af93acaf`).
Standalone Prepared IR, zero imports. Trained on esbuild and Axios. Both
IR builds use hot calls, outlining and branch hints. Enabling typed
branches selected 135 sites. Without it the original binary was byte
identical. Final SHA-256
`655246f56f7e360032e71fcd0542ba285423c719f5beaf55ed478529b93d62a1`.

Six process groups, 48 warmups and 32 rotating blocks of two full parses
per lane in each group. Medians of group medians in milliseconds. Startup
is process and harness overhead. Load includes module compilation for
Wasm. The historical direct build embeds the same input.

| Lane | Startup | Load | Init | Input | Cold | Warm | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control A | 24.474 | 7.125 | 18.482 | 8.965 | 66.003 | 7.617 | 2370752 |
| Control B | 25.123 | 7.120 | 18.353 | 9.390 | 66.898 | 7.682 | 2370752 |
| Typed | 25.862 | 7.077 | 18.536 | 8.877 | 66.222 | 7.426 | 2372356 |
| Historical direct | 25.674 | 7.511 | 26.256 | 0.005 | 276.191 | 73.798 | 2925509 |
| V8 | 24.352 | 2.210 | 0.001 | 0.001 | 18.294 | 4.056 | — |

The median paired warm time fell 3.05% against the two identical controls,
with improvements in all six groups (1.48–4.03%). Paired speed was 0.545×
V8. The module grew 1,604 bytes. Prior shared compilation took 39.106 s
plus 47.966 s for O4. Single-run profile training and application took
1.159 s and 0.314 s versus 0.743 s and 0.267 s for the control.

All 23 ASTs, 41,890 tokens, two API cases, three input replacements, seven
mutation cases and 256 extra differential inputs matched. Both the normal
and mutation builds reproduced their measured hashes after review fixes.
44 focused tests passed. No local Test262 run.
