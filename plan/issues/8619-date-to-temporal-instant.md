---
id: 8619
title: "Temporal library: Date.prototype.toTemporalInstant"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: feature
area: runtime
language_feature: Temporal
goal: ir-full-coverage
parent: 8341
related: [8341, 8373, 8375, 8576, 8579]
depends_on: [8576]
assignee: "ttraenkler/temporal-lib-2"
---

# Temporal library: Date.prototype.toTemporalInstant

`new Date(0).toTemporalInstant()` gives the Instant of the same time. It is the one member that Temporal adds outside its own
object, so a program can need the library without the word `Temporal`. As before, a program sees the library only when the
mechanism of #8373 exists, so no test262 file turns green by this issue.

## Implementation Plan

### Measurement

`test/built-ins/Date/prototype/toTemporalInstant` has 8 files (2026-12-22). A ninth, `staging/sm/Date/to-temporal-instant.js`,
is outside the editions.

### Target structure

| Module | Concern |
| --- | --- |
| `legacy-date.ts` (new, the name of the design in #8341) | the method |
| `index.ts` (grows) | defines it on `Date.prototype` when the library starts |

The method reads the time with `Date.prototype.getTime`, which throws the TypeError that RequireInternalSlot asks for, and
reuses `epochMillisecondsToNanoseconds` and `createTemporalInstant`. An invalid Date has the time NaN, and the range check
of `epoch.ts` throws the RangeError of NumberToBigInt.

It stands in a class because a class body is strict code. In a sloppy function of the joined script, a primitive receiver
gets a wrapper, and the Prepared path has none for a Symbol.

### What must bring the library in (for #8373)

- **The name decides, not `Temporal`**: the text of the program has an identifier or a string literal with the value
  `toTemporalInstant`, with escapes resolved. That covers `d.toTemporalInstant()`, `d["toTemporalInstant"]`,
  `const { toTemporalInstant } = Date.prototype` and the name as an argument, as in
  `Object.getOwnPropertyDescriptor(Date.prototype, "toTemporalInstant")`.
- **The native catalog already has a row for this member.** Today `typeof`, `in`, the descriptor and a computed name find a
  function without the library, but a call is refused at compile time (compiler of 7dea763bf9, 2026-12-22). So a name put
  together at run time (`d["toTemporal" + "Instant"]()`) needs no library to be read, but its call does.
- **Known limit of the rule, for step F1 of #8341:** a program can list the keys of `Date.prototype`, for example with
  `Object.getOwnPropertyNames(Date.prototype)`, and reach the method without having its name in the text.
- The library must have started before the first statement of the program, because it replaces that row.

### Acceptance

- The 8 files pass in Node.
- A compiled program that never names `Temporal` gives the expected answers for valid and invalid dates, for receivers that
  are no Date and for the properties of the function, with no abort body in the library.

## Results

2026-12-22. The library's source runs in Node with the test262 harness; the test262 runner was not used, and the library was
added by hand.

| | Passes in Node, not compiled | Compiled on the Prepared path |
| --- | --- | --- |
| the 8 files of `built-ins/Date/prototype/toTemporalInstant` | 8 | not run |
| the program of the issue test, 24 answers | equal to a literal | compared with Node by the test, which the pre-push hook runs |
