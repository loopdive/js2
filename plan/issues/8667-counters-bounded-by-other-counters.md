---
id: 8667
title: "Loop counters whose start, step or bound is another counter are stored as integers"
status: in-progress
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops
es_edition: multi
goal: performance
# Not on main yet, and needed first: 8382 (PR 8463).
related: [8379]
assignee: "ttraenkler/claude-linear-neutral"
origin: "Known limit of issue 8382; project lead, 2026-12-22: sieve on linear memory faster than V8"
---

## Problem

`countersOf` (`src/ir/analysis/induction.ts`) proves that an f64 slot always holds an int32 only when the slot starts at a
constant and moves by a constant, below a constant or a length. The two hot loops of `mixed/sieve` are outside of that:

```js
for (let i = 2; i * i < N; i = i + 1)
  if (isPrime[i]) for (let j = i * i; j < N; j = j + i) isPrime[j] = 0;
```

`i` is bounded through its square, `j` starts at a product and moves by `i`. Both stay f64: each of the 240,000 rounds of the
inner loop adds and compares in f64 and converts the index. An f64 addition takes three cycles before the next round can
start, an i32 addition one.

## Implementation Plan

1. `src/ir/analysis/counter-bounds.ts` and the version of `induction.ts` that uses it come from PR 8486, unchanged and in a
   commit of their own: how far a condition lets a counter go is asked in one place, by the proof on the source and the one on
   the IR.
2. `src/ir/analysis/induction.ts`: the proof answers a **range** instead of asking for a constant. `IntegerRanges.rangeOf`
   gives the integer range of a value from its definition: a constant, a length, a sum, difference or product of two ranges,
   and a read of a slot. A read takes everything that flows to it in the SSA view: a step ends one step behind the last value
   its loop's condition lets through, every other write brings the range of what it stores. A product that may be `-0` (zero
   times a negative number) has no range, since an i32 has no `-0`.
3. Nothing is repeated until no counter is added: `j` asks for the range of `i` when it needs it, and a value that depends on
   itself has none. The step does not change its sign and is not zero. The condition bounds the counter itself or its
   square: `i * i <= L` leaves `i` between `-floor(sqrt(L))` and `floor(sqrt(L))`, whatever its sign and its way, and also
   where the f64 square is rounded. A slot the front end already stores as i32 has a range too, so
   `j = i + 1` below `i++` is covered.
4. `src/ir/analysis/integer-range.ts`: the arithmetic on ranges moves out of `static-numeric-range.ts` (the proof on the source)
   and serves both.
5. `src/ir/passes/narrow-counters.ts`: an f64 sum, difference or product that always is an int32 gets an i32 twin, and steps,
   comparisons and truncations use it. This replaces the roles of `CounterWrite`.
6. Nothing else learns of this. No second range proof on the source, no new pass.

### Acceptance

- Both counters of `mixed/sieve` are i32 on both backends, and its inner loop has no conversion between i32 and f64.
- Loops at the edges keep f64 or are exact: a bound close to 2^31 with a large step, a step that can be 0 or negative, a start of
  `-0`, a product of a negative and zero, a fraction, `NaN`, a counter written in the body, a `break`, a counter read behind the
  loop, and a counter captured by a closure.
- Random loops against the JavaScript engine on both backends: no difference.
- No benchmark slower on either backend; Acorn 23/23 files and 2/2 API cases.
