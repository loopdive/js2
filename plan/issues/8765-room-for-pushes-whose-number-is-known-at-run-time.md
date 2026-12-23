---
id: 8765
title: "Room for the pushes of a loop whose bound is known only at run time"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8666 (its PR).
related: [8764]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Measured for #8666; project lead, 2026-12-22: arrays and number loops close to V8 or faster"
---

# #8765 — Room for the pushes of a loop whose bound is known only at run time

## Problem

`function f(n) { const a = []; for (let i = 0; i < n; i++) a.push(i); return a; }` is the usual way to build an array. #8666 gives
room only where the number of pushes is known when the program is compiled, so this vector still grows step by step.

Room set by hand in the module of such a function, ms for 10^6 pushes, 2026-12-23 03:12, load 100 to 185:

| Elements | WasmGC | with room | linear | with room |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 4.35 | 2.47 | 3.01 | 1.67 |
| 1,000 | 2.42 | 1.58 | 2.17 | 1.28 |
| 10,000 | 5.61 | 1.80 | 2.68 | 1.27 |
| 100,000 | 6.99 | 2.56 | 2.57 | 1.34 |

## Implementation Plan

**First #8764**, which makes the growing itself cheaper. Measure again after it, and build this only if at least 1.3 times is left.

1. **Which bounds.** A `const`, a parameter or a local that is not written between the allocation and the loop, or the `length` of
   an array that does not change there. The room is only a hint: a value that is no number, or a wrong one, may cost memory or time,
   never the answer. So the value may be tested for its type without converting it, and `valueOf` never runs for the hint.
2. **Which bodies.** The rule of #8666 (`completesNormally`) refuses `a.push(xs[i])` for an ordinary array `xs`, because the read may
   run a getter. That is the most frequent body. Decide with a count over real programs whether a hint may be given there with a
   smaller limit, so that loops that throw early cannot fill linear memory.
3. **The allocation** takes its capacity from a value: clamped to `[0, MAX_ELEMENTS_AHEAD]` and to what the loop can push.

### Acceptance

- The table above, measured again: at least 1.3 times as fast on both backends from 100 elements on, not slower below.
- No benchmark slower or with more memory. A loop that throws early, many times, does not fill linear memory.
- Quality: the room of #8666 and this one are one question with one answer, not two paths.
