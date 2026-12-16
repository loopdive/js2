---
id: 7784
title: "Skip repeated realm initializer calls after successful initialization"
status: done
completed: 2026-12-04
sprint: current
created: 2026-12-04
updated: 2026-12-04
priority: high
task_type: implementation
area: runtime
goal: ir-full-coverage
related: [7354, 7778, 7779]
assignee: "ttraenkler/codex"
---

# Builtin realm initialization on repeated property access

## Implementation Plan

An instrumented Acorn integration ran the builtin realm initializer 9,876,629 times in a warm self-parse. The initializer accounted for 3.22% of samples on the corresponding optimized build. Most entries came from lookup and function classification after the realm had finished initializing.

Guard the existing initializer calls in builtin lookup, function classification and singleton reads with the instance's completed-state check. Initialization, reentry and failure continue through the existing initializer. Exercise those states in the native kernel fixture. Compare the full Acorn tree and warmed parse time on the same standalone compiler, with identical inputs and optimization settings.

## Verification

On main `d81d0afa8e1d`, the native kernel suite passed 38/38 before and 40/40 after the change. The two added cases exercise reentry and failure with both fixture layouts. Type checking passed.

The independent Acorn comparison used the same compiler as integration PR #7821 at `8efbae7f9b28`, adding only this runtime change. Both raw and O4 artifacts matched all 23 native ASTs, including Acorn's own source, with zero imports. The raw compiler emitted zero abort bodies. The raw module grew by 1,197 bytes and the O4 module by 1,087 bytes (6,535,120 to 6,536,207). Compiler time was 596.1 s and Binaryen optimization took 142.5 s under concurrent development load.

Three instrumented self-parses per raw artifact issued 6,632,181 source property reads and 6,865,149 realm lookups each. Initializer entries fell from 9,876,629 to 376,826. The timing trial used separate uninstrumented O4 modules and the same original JS source and driver. SHA-256 of the baseline O4 was `a4800209e4eaa9ee17b0f53774dcdb18edf02651d4146e9d7812ec80f30143ba`; SHA-256 of the candidate O4 was `220c47b54f575f8b96015a94607f84bfcd1f786d80cb056e22956973f224a550`.

| Node 25.9.0, warm self-parse | Baseline | This change | Direct Wasm | Native JS on V8 |
| --- | ---: | ---: | ---: | ---: |
| Forward median, ms | 268.66 | 259.91 | 71.18 | 3.95 |
| Reverse median, ms | 279.55 | 263.03 | 71.70 | 4.00 |

Each rotation used four fresh processes, 16 warmups and 18 rotating paired blocks with two parses per lane per block. The paired median reduction was 3.23% forward (95% block-bootstrap interval 2.76–4.73%) and 5.25% reverse (4.72–6.22%). Candidate module compilation took 13.29/14.86 ms, instantiation and module initialization 25.60/31.27 ms, and process/harness startup 23.82/25.43 ms. Cold first parse took 804/1,276 ms. Other build work ran concurrently. These absolute times are specific to this trial.
