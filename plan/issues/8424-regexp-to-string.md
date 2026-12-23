---
id: 8424
title: "RegExp.prototype.toString and the conversion of a RegExp"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: RegExp.prototype.toString
goal: ir-full-coverage
depends_on: [8423]
related: [7557, 7807, 8142]
assignee: "ttraenkler/claude-lead"
---

# #8424 -- RegExp.prototype.toString and the conversion of a RegExp

## Problem

On the Prepared path (standalone) the realm holds the function object of `RegExp.prototype.toString` and no algorithm
behind it. `String(/a/)`, `"" + /a/` and `/a/.toString()` abort at run time, or the program is refused where it creates
no function value.

## Implementation Plan

Measured before the change (#8423's census, 2026-12-22): six of the nine files left under
`annexB/built-ins/RegExp/prototype/compile` end in `regexp.toString()`. The yield over all RegExp files comes from a
run, below.

- `src/ir/program/regexp-to-string.ts`: §22.2.6.17 over any object: "/" + ToString(source) + "/" + ToString(flags).
- `conversionMethods` (`dynamic-builtin-methods.ts`) gets one row, next to `Error.prototype.toString`. That one list
  serves ToPrimitive, a method call and a call through `Function.prototype.call`, so no second path is needed.
- The two reads and conversions are one shared function per program (`REGEXP_TO_STRING_HELPER`), registered as #8142
  registers `Array.prototype.toString`'s join.
- Quality: no RegExp-specific branch in the conversion code; every read is an ordinary [[Get]], so an own `flags` or a
  replaced `toString` answers.

## Result

Census on the Prepared path, real harness, 2026-12-22, 985 files, the lists of #8410, #8411 and #8423 together: RegExp
with its prototype methods, the String methods that take a RegExp, and RegExp's annexB and `staging/sm` folders. The
generated property classes and most of `String.prototype.split` and of the syntax tests are not among them. 822 pass.

- 8 files pass that failed in the censuses of #8410 and #8423: the six compile files, `Symbol.species/return-value.js` and
  `staging/sm/RegExp/constructor-IsRegExp.js`.
- No file that passed in a census of #8234 to #8423 fails now. No single base run over the 985 files was made.
- Size: programs without a RegExp keep their bytes. One that holds a RegExp and converts an object grows by 722 to 1,240
  bytes (the review's measurement over more programs than the first four). A program that also uses `Symbol` pays 770 to
  933 of them while its conversion still aborts (#8426).
- Aborts by name: a Proxy receiver. In a program that uses `Symbol`, the conversion of a RegExp still aborts (#8426).
- A module that runs no top-level code writes its conversions in place. There the conversion of `source` reached
  RegExp.prototype.toString again without end, and the compiler ran out of stack. Such a module now shares the
  conversions, as it does with the Array family. On main 999d893268 such a program was still
  refused by name (`js.closure.call:0 needs runtime function materialization`). With main 3d4df07838 merged it compiles
  and answers as node does (2026-12-23).
