---
id: 10859
title: "Comparing a text with a literal takes 110 instructions"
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
itself, so a tokenizer still pays for the whole comparison. In the native build of a `switch` over twelve keywords that is
110 of 188 instructions: seven registers saved for a call that flattens joined strings, two questions for stored hashes
that a cut text does not have, whether the literal is flat, whether the units of both lie in their arrays, and up to four
branches on the length.

## Implementation Plan

- `src/backend/wasmgc/program/literal-string-equality.ts`, where comparisons with a literal already get helpers of their
  own: the equality of two strings with a literal on the right calls `__str_equals_literal`. That is the front of
  #10813, then lengths and units for a flat text, and `__str_equals` for any other.
- `src/backend/linear/sequence-scans.ts`: `equal` takes ranges that the caller knows to be valid, as all three users do.
  Fewer than 16 bytes are compared in one step, which reads the 16 bytes that end with them: the header of a string lies in
  front of its units.
- The four copies of "a flat string, whose array is there" in `literal-string-equality.ts` become one, `requireFlat`.

Acceptance: answers as Node around 8 and 16 units; no loss in V8, in Octane and Acorn. Quality criterion: no layer grows.

## Result

Measured 2027-01-01 on a cloud box against main ff657ff22f, smallest of several runs.

| Program | Before | After |
| --- | --- | --- |
| native: `switch` on twelve cut texts | 6.83 ns | 5.07 ns |
| native: two cut texts | 5.44 ns | 4.95 ns |
| native: `switch` on twelve literals | 4.39 ns | 4.14 ns |
| native: small interpreter | 5.44 ms | 5.26 ms |
| native: small parser | 0.97 ms | 0.94 ms |
| V8, WasmGC: `switch` on cut texts | 10.2 ns | 8.8 ns |
| V8, linear: `switch` on cut texts | 7.5 ns | 6.1 ns |
| V8, WasmGC: `switch` on literals | 6.4 ns | 6.8 ns |
| V8, linear: `switch` on literals | 4.3 ns | 4.9 ns |
| V8, WasmGC: values of unknown kind, twelve cases, two cases | 7.7, 4.3 ns | 7.9, 5.3 ns |
| V8, linear: values of unknown kind, twelve cases, two cases | 5.4, 2.9 ns | 5.8 to 7.7, 3.3 ns |
| V8, parser and interpreter on WasmGC | 1.24, 12.2 ms | 1.25, 12.2 ms |
| V8, parser and interpreter on the linear backend | 1.24, 10.3 ms | 1.26, 10.2 ms |

**What it costs.** In V8 a `switch` on texts that are literals of the program loses 0.3 to 1 ns, on the linear backend up
to 2 ns in some runs. The new function does not ask for the hashes, so two different texts of one length that both have one
are compared by their units, and V8 chooses other calls to copy into the `switch`. The native build gains there, too. The
interpreter, which consists of such `switch` statements, shows no loss, the parser about 1 %.

`npm run check:speed`: Acorn 1.02 times as fast on WasmGC, 1.01 times as long on the linear backend, no program regressed.

**Checked.** 40 random programs print on both backends what Node prints. The code lines of the output layer fall by 22, the
other layers keep theirs. Programs grow by 64 to 260 bytes, the interpreter by 4 KB.

**Review** (second agent, fresh context): pass with findings, no wrong answer in 16 programs on both backends. Fixed: a
parameter and a wrapper in `#sameBytes` left without a second use, the comment on reading in front of a range, the names of
the new local variables, the remaining copies of the instruction helpers, a nested condition in `fuse`, a test for the
sequence without a header, and the missing figures above.

**Tried and left out.**

- The units of a literal of up to eight units as constants: 4.7 ns native, but the constants at each comparison made V8 copy
  less, and a `switch` on literals up to 20 % slower.
- No question for hashes anywhere: two different literals of one length 15 % slower.
- The new function also for `value === "text"` with a value of unknown kind: 17 % faster for cut texts of the same length,
  10 % slower for literals, which is what syntax trees hold.

**Left.** The `switch` reads a character by a call, and V8's share on WasmGC is the loop over the units.
