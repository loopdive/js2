---
id: 10859
title: "Comparing a short text in linear memory takes up to four branches"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: runtime
goal: performance
related: [3673, 8493, 10168, 10789, 10813]
---

# A text that was cut out of another, against a literal

## Problem

Since #10813 a text is equal to itself after one question. A text that was cut out of a source is never the literal
itself, so a tokenizer still pays for the whole comparison. On the linear backend, and so in native programs, that
includes two tests whether the units lie in their arrays, and up to four branches on the length.

## Implementation Plan

`src/backend/linear/sequence-scans.ts`: `equal` takes ranges that the caller knows to be valid, as all its users do. Fewer
than 16 bytes are compared in one step, which reads the 16 bytes that end with them: the header of a string lies in front
of its units.

Acceptance: answers as Node around 8 and 16 units; no program slower than on main, in V8 and native, in Octane and Acorn.
Quality criterion: fewer lines, no layer grows.

## Result

Measured 2027-01-01 on a cloud box against main c264bca38c, smallest of several alternating runs.

| Program | Before | After |
| --- | --- | --- |
| native: `switch` on twelve cut texts | 6.87 ns | 6.28 ns |
| native: two cut texts | 5.43 ns | 4.93 ns |
| native: `switch` on twelve literals | 4.24 ns | 4.25 ns |
| native: values of unknown kind, twelve cases, two cases | 5.23, 2.33 ns | 5.32, 2.46 ns |
| native: small interpreter | 5.61 ms | 5.47 ms |
| native: small parser | 1.04 ms | 1.00 ms |
| V8, linear: `switch` on cut texts | 7.6 ns | 6.6 ns |
| V8, linear: `switch` on literals | 4.35 ns | 4.35 ns |
| V8, linear: values of unknown kind, twelve cases, two cases | 5.4, 2.9 ns | 5.4, 2.9 ns |

Native programs lose 0.1 ns in a `switch` on values of unknown kind (smallest of 25 runs). Such a text is told apart by its
hash before the changed comparison, whose smaller code changes the registers that clang chooses for the function around it.

The code for WasmGC does not change. `npm run check:speed` finds seven of eight programs identical; the eighth, Acorn on
the linear backend, takes 9.37 ms against 9.45 ms in eight alternating runs of each build.

**Tried and left out.**

- A function of its own for the equality with a literal, without the question for the hashes: 5.1 ns native instead of 6.3
  and 8.8 instead of 10.2 ns in V8 on WasmGC for cut texts, but in V8 a `switch` on texts that are literals lost 0.3 to
  1 ns, because two of them with one length are told apart by their hashes, and because V8 then copies other calls.
- The same with the question for the hashes, or only for texts without one: still 0.2 to 0.5 ns slower for values of
  unknown kind in V8, and little or no gain for cut texts.
- The units of a literal of up to eight units as constants: a `switch` on literals up to 20 % slower in V8.

**Left.** The first of these for native programs alone, where it gains everywhere: the pass that would make it does not
know yet that the program will be native.

**Checked.** The comparison is tested for 0 to 33 characters with each neighbour changed, and for strings at the end of
memory.

**Review** (second agent, fresh context; it saw this change together with the function that was left out): pass with
findings, no wrong answer in 16 programs on both backends. Fixed: a parameter and a wrapper in `#sameBytes` left without a
second use, the comment on reading in front of a range, a test for the sequence without a header.
