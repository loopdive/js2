---
id: 10068
title: "`console.log(\"%s\", x)` stops with \"Not supported by js2\""
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: standalone-mode
related: [7172, 7709, 8896, 9554]
---

# #10068 — A format string of the console stops the program

## Problem

```js
console.log("%s", "x"); // Error: Not supported by js2: console output of a format string
```

This happens in every program that prints no object besides, on every target of the IR path. Since #8896 that is the only path.

## Cause

The realm's own console methods print primitive values and stop at a format string; a program that may hold one gets the console
library (`consoleLibrary`). Whether it may was asked of the type of the first argument, which had to be a literal type with a `%`.
Since #9554 js2's own flow gives the types of JavaScript files, and that says `string` for each string.

## Implementation Plan

`mayPrintObjects` asks the text instead of the type: a literal by itself, any other first argument that may be a string by whether
the program spells a directive anywhere. That also finds `texts.found` and a parameter, which no type told. The directives are
one list for this and for the realm's methods (`FORMAT_DIRECTIVES` in `src/shared/contracts/console-output.ts`), so `"100%"` no
longer brings the library.

A first argument whose text can't hold a `%` is no format: `took ${ms} ms` and `"n is " + n` with numbers, `typeof v`.

Cost: in a program with exports, a first argument that is an unknown string brings the library (about 410 KB) if any text of
the program spells a directive, also an unrelated one. Programs that run to their end while compiling stay small.

Acceptance: such calls print as in Node; a program whose texts spell no directive stays without the library; the 805 proving
programs keep their bytes.

Quality: the type-based test is gone; the directives and the test for them stand once, beside each other.

## Result

2026-12-27: `tests/issue-10068-format-strings.test.ts` and `tests/issue-7172-prepared-console-objects.test.ts` pass, and
`scripts/prepared-byte-identity.mts` gives the same 805 programs.

A directive that only exists at run time (`"%" + letter`, a text from outside) still stops the program.

`tests/issue-9396-console-output.test.ts` stopped on main since the older compiler was removed (it asked for `ir: false`); it now
tests the one compiler there is.
