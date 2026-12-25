---
id: 9242
title: "Prepared IR path: Number.prototype.toLocaleString groups its digits"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8803, 9147, 9149]
assignee: "ttraenkler/npm-corpus"
---

# `(1234567.891).toLocaleString()` printed `1234567.891`

Node prints `1,234,567.891`. The realm answered ToString's text, and a program that held no Number.prototype ended with an
error by name.

## Implementation Plan

Engines with the locale `en-US` round the shortest digits that round-trip to three fraction digits, a half away from
zero: `1.0005` prints `1.001`, though the double lies below it. So the text the realm already makes is all the input.

- `src/runtime/wasmgc/values/number-locale-text-body.ts`: a new body beside `number-shortest-exponential-body.ts`. It
  reads the digits, rounds them, and writes the sign, the groups and the fraction. Both bodies use `stringScan`, the
  frame of `escape` and the URI functions, which replaces the copy that the exponential body held.
- `js.object.number-locale-text` is declared and registered next to `js.object.number-exponential-shortest`.
- `src/ir/program/dynamic-number-format-methods.ts`: `toLocaleString` calls it. No argument, `undefined` and the text
  `"en-US"`, compared at run time, give this format. Another locale (also `"en"` and a list of locales), or options, end
  the program by name: the realm has no Intl. They were ignored before, which was right only where the number needs no
  grouping and the locale or the options change nothing, as for `(5).toLocaleString("de-DE")`.
- `src/ir/objects/inherited-member-reads.ts`: `toLocaleString` is no longer left out of the members that hold a
  primitive's prototype (#9147), so `(1234.5).toLocaleString()` runs in a program that names nothing else of Number.

A BigInt still ends by name where the program does not hold its prototype, and is not grouped where it does.

Acceptance: `tests/issue-9242-number-locale-text.test.ts` agrees with Node, 20,000 pseudo-random numbers among them.
Code quality: one new body from the shared idioms, no second formatter, one special case less in `wrappersReadFrom`.
