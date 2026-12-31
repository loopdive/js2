---
id: 9813
title: "Test a RegExp choice's first consuming instruction before saving the alternative"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: regexp
goal: performance
related: [9793, 9790, 9785]
---

# Resolve a consuming choice before saving its alternative

With 40a7492d594ca on 2026-12-26, the RegExp backtracking VM took
60.1% of exclusive CPU samples in the dynamic marked workload on
WasmGC and 58.5% on Linear. The interpreter often pushes an older
pending choice only to discard the new one on the very next test.

## Implementation Plan

In src/runtime/wasmgc/values/regexp-vm-bodies.ts handle a SPLIT whose
preferred target consumes one UTF-16 unit. Share CHAR, ANY and CLASS
tests with src/runtime/wasmgc/values/regexp-vm-arms.ts. On a miss go to
the second target without changing the prior choice. On a hit preserve
the original position for backtracking. Both steps count, and with one
step left preserve the normal handoff. Keep the existing instruction
format and legacy output.

Check both directions, captures, nested alternatives, repeated stack
growth and the exact budget boundary against the existing controls.
Compare uninstrumented full marked documents on WasmGC, Linear,
native V8 and the direct compiler. Check actual HTML and dynamic
regular expressions separately from timing.

## Result

The Prepared VM tries the first unit before saving a second choice.
The dispatcher now routes SPLIT, CHAR, ANY, CLASS and JMP around the
capture-write checks. A failed test preserves any older pending choice.
A successful test keeps the position before consuming input. With one
step left the VM still hands off at the original instruction boundary.
The direct emitter keeps its original order and eager frame saves.

On Node 25.9.0, marked 18.0.2, O4, the warm median dropped from 21.348
to 18.606 µs per document on WasmGC and from 23.303 to 20.106 µs on
Linear. Paired medians improved 12.87% and 13.48% over 40a7492d594ca.
V8 took 2.480 and 2.466 µs in the respective runs. The direct compiler
took 456.794 and 447.997 µs. Each target used 64 paired batches of 440
dynamic documents in two processes with reversed variant order.

Testing only the preferred unit saved 2.47% and 6.54%. Sharing the
generated frame-save code through the common dispatch saved 77 and 122
bytes against that first trial but lost most of its speed benefit.
The final dispatch shares the source helper and emits two save sites.
Modules grew by 288 and 443 bytes over the parent.

All eleven HTML results matched on both targets and the incorrect seed
matched none. The 76 focused tests and 184 selected standalone Test262
cases passed. Interpreter checks matched all 12,768 offset and capture
results. O4 dynamic RegExp checks matched all 104,744 observations
across both targets and both static and separate linkage.
