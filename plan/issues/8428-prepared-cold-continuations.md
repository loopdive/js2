---
id: 8428
title: "Share typed cold continuations after standalone WasmGC optimization"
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
related: [8422, 8362, 7682]
assignee: "ttraenkler/codex"
---

# Reduce the amount of machine code generated for the first parse

## Evidence

On 22 December 2026, #8448 at cc34345b57be9, the two identical controls had
a first parse of 76.93 and 75.68 ms. Experimental post-O4 extraction moved
398 and 544 regions out of line and took 50.00 and 48.50 ms respectively.
The paired warm gain was inside control variation. The larger extraction
reduced the native code of 233 common TurboFan bodies from 2,131,940 to
1,434,060 bytes. Sharing identical outlined functions also addresses the
increase in Wasm size. Training inputs were esbuild and Axios. The held-out
Acorn 8.16.0 self-parse exercised 14 of the 544 moved regions.

## Implementation Plan

- Use the existing named Wasm branch profile and opt-in cold arm information
  from training. Match by unique name and complete opcode sequence.
  Immediates may differ. Liveness, types and branch targets always come from
  the current module. Profile data selects where to split. It never proves a branch dead. Keep contexts, unprofiled compilation
  and JS-environment output unchanged.
- Under src/wasm, reuse the code-immediate walker and WasmEncoder. Compute
  live locals across branches, joins and loops. Reject unknown control flow,
  exception handlers, outward branches, parameterized blocks and returns.
  Move complete arms only. Pass live inputs, return stack results followed
  by live writes, and restore the latter before continuing. Preserve effects.
- Share byte-identical typed helpers, append indices, remap hint locations,
  and validate before publishing a module. No source-specific names or offsets.
  Keep analysis separate from encoding, with no second opcode decoder.
- Exercise forced cold arms, loop-carried writes, aliases, observable effects,
  skipped candidates, missing profiles and duplicate code. Require original
  Acorn ASTs, tokens, API and runtime source replacement checks. Compare
  process-balanced first and warm parses, module size and machine code.

## Result on 2026-12-22

Opt in with `--external-branch-profile training.wasm profile.json --outline-cold`
in the dogfood trainer. Apply the resulting profile through the existing
`wasmBranchProfile` option after the last optimization round. Training counts
initialization and warm runs of esbuild and Axios. The compiler considers
complete arms of at least 48 bytes and never deletes the unobserved alternative.
Unknown custom metadata vetoes splitting. The Binaryen provider and import
policy are unchanged. Re-pinned the whole-file digest after editing optimize.ts.

Acorn 8.16.0, runtime UTF-16 input, ECMAScript 2025 module, Node 25.9.0.
Reused the same Prepared standalone O4 input from cc34345b57be9
(`bc8c0fe5d474955c33a189d85f014eb9b207ad14143c9cdf5edc71ffdb11250d`).
Its recorded compile and O4 times were 42.67 and 56.69 seconds. Binaryen
omitted unsupported flatten on both sides. The final replay of training and
application took 385 and 223 ms. These are offline costs.

Six rotated groups, 48 warmups and 36 blocks of two full parses per lane per
group. Two identical controls. The direct lane reuses the historical artifact.
The table reports process medians in ms (post22ProdPair0 through 5).

| Build | Read/hash | Load/compile | Init | Input | Harness | First | Warm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Named hints | 1.67 | 7.20 | 17.99 | 10.33 | 27.23 | 87.76 | 8.87 |
| Same control | 1.62 | 7.15 | 16.87 | 9.89 | 26.89 | 88.86 | 8.88 |
| Outlined | 1.55 | 7.11 | 16.81 | 9.39 | 26.95 | 53.43 | 8.84 |
| Direct | 1.94 | 7.85 | 29.01 | 0.01 | 26.61 | 324.69 | 79.11 |
| Native JS | 0.63 | 2.55 | — | — | 27.63 | 21.01 | 4.36 |

Paired warm time changed by +0.07% against both controls, within control
variation. Paired speed was 0.485× native JS. The benefit is the first parse
and size. Wasm shrank from 2,190,444 to 2,145,371 bytes with 291 shared
helpers. The 228 common TurboFan bodies in machineProd22.log shrank from
2,119,628 to 1,509,864 bytes. These counts exclude other compiled functions.

The outlined artifact
`4f38d381f59e90e4f6138403b6f5e21ed7649484272f0663b821564b33acf994`
has zero imports and passed 23 AST, 41,890 token, two API and three source
replacement comparisons. Repeating without masks reproduced the original
hinted binary byte for byte. The review found that writing a non-null
reference in both branches of a nested conditional does not establish Wasm
initialization after the join. The planner now checks lexical initialization
independently of liveness and leaves unsafe arms in place. The regression
test also verifies the other arm can still move.

36 scoped tests passed. No local full Test262 or full Vitest run.
