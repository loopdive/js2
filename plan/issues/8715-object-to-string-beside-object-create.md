---
id: 8715
title: "Converting an ordinary object to a string aborts in a program that also calls Object.create"
status: backlog
priority: medium
sprint: current
created: 2026-12-23
updated: 2026-12-23
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
goal: standalone-mode
related: [7671, 8709, 7609]
---

# #8715: converting an ordinary object to a string aborts in a program that also calls `Object.create`

## Problem

On the Prepared path these programs abort at run time; node answers `[object Object]1`:

```js
var c = Object.create({}); var o = { valueOf: function () { return {}; } }; var out = o + 1;
var p = { x: 1 }; var q = Object.create(p); var out = p + "";
```

(The second one gives `[object Object]`.) The reason the program carries: "ToPrimitive of an object without a toString,
in a program whose Object.create may leave a chain without the root". The two parts need not touch: one `Object.create`
(or an object literal with `__proto__`) anywhere and one conversion of an object without its own `toString` anywhere is
enough.

Main answered both until PR 7635 (2026-11-29, #7671). That one stopped a wrong answer: an object whose chain ends at
`null` must throw a TypeError, and got `"[object Object]"`. The conversion cannot tell the two chains apart, because a
program that does not hold the Object family has no `%Object.prototype%` it could name
(`dynamic-value-chains.ts`, `rootToString`; `ProgramObjects.createsFromPrototype`).

## Measurement

2026-12-23, main `e947ba83`, IR path, standalone, official runner. Candidates: the 712 test262 files that contain
`Object.create` or `__proto__`; the runner executed 603 (not the 86 of `staging/sm` and 23 of `intl402`, which its
filter leaves out). 410 pass. The runner's record drops the reason of an abort, so the 128 files that end in
`unreachable` were compiled again and the reason read from the program's own table.

**3 of the 603 files abort for this reason:**

- `test/built-ins/String/prototype/charAt/pos-coerce-err.js`
- `test/language/expressions/object/accessor-name-computed-err-to-prop-key.js`
- `test/built-ins/String/prototype/charCodeAt/pos-coerce-err.js`

All three convert `Object.create(null)` and expect the TypeError. So they need the other half, the end of the chain at
`null`; no executed test262 file stops first at the loss described above, an ordinary object that gets no string.

A file that stops earlier for another reason may reach this one later. test262 says little about ordinary scripts here:
its files rarely convert a plain object to a string, scripts do.

## Implementation Plan

To be written by the owner, before code. Two directions, neither tried:

- hold the Object family in a program with both parts, so that the conversion walks to the real root
  (`dynamic-value-chains.ts` already does this where the family is held);
- narrow `createsFromPrototype` to calls whose prototype may be `null` or may have such a chain.

Acceptance: both programs above agree with node; the null-prototype programs of
`tests/issue-7671-ordinary-to-primitive-miss.test.ts` still never give a string.
