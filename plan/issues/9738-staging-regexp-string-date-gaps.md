---
id: 9738
title: "Prepared path: small gaps of RegExp, String and Date that the staging tests of test262 showed"
status: done
assignee: ttraenkler/es5-rest
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: regexp
goal: spec-completeness
sprint: current
related: [8297, 8157, 9624, 9676]
---

# #9738 — small gaps of RegExp, String and Date

## Problem

16 files of `staging/sm` about RegExp, String and Date fail on main 830afd8b6 (2026-12-26). Each program below comes from
one or more of them:

| Program | Before |
| --- | --- |
| `Date.parse("Jan 5 1998 10:00")` and other texts that only Node's fallback reads | NaN |
| `/x{2147483648}/` | the pattern is refused |
| `Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get.call(proxy)` | run-time abort |
| `x.replace(/(.+)/g, "$1$1…")` with a result longer than a string can be | the array is made: out of memory |
| `String.prototype["trimLeft"].call(s)` | run-time abort |
| `String.prototype[key].call(null)` with `key` `"constructor"` | run-time abort |

## Implementation Plan

- **Dates** (`date-parse-body.ts`): the ISO format first; where it fails or leaves text, one reader (`calendarText`) takes
  the parts in any order as Node does: up to three numbers, a month name, a time, a zone. It replaces the separate
  readers of the RFC and the `toString` formats.
- **Counts** (`RE_UNREACHED_REPEAT`, `regexp-bytecode.ts`): no string has 2^29 parts. A minimum above that of something
  that takes a character matches nothing; such a maximum is no limit. Both compilers (`regexp-compiler/compile.ts`,
  `regexp-pattern-compiler/parse.ts`) read the one constant.
- **`flags` of a proxy** (`proxy-regexp-flags.ts`): each [[Get]] may run a trap, which the kernel's getter cannot call. A
  rung before the native getters answers a proxy, and only in a program that holds proxies.
- **`replace`** (`realm-regexp-replace.ts`) of a RegExp with the flag `g` by a text: an append beyond a string's longest length throws the RangeError, and the
  buffer never grows beyond it.
- **Older names** (`method-aliases.ts`): one table names `trimLeft`, `trimRight` and `toGMTString`.
  The rows of the realm and the survey of methods held as values (`builtinMethodName`) read it.
- **`X.prototype[key]`** with a computed key other than a number or `Symbol.<name>` may read any method of that prototype, so the realm holds them all as values,
  as #9343 does for `Reflect[key]`.
- **`X.prototype.constructor`**, by name or a computed key, counts as a read of `X` as a value.

**Acceptance criteria.** Correctness: every program above agrees with node; no test262 file of Date, RegExp or String is
lost. Code quality: one reader for all date texts, one table of aliases, one constant for both RegExp compilers.

## Result

2026-12-26. Every program of the table agrees with node (`tests/issue-9738-staging-regexp-string-date-gaps.test.ts`).

- Of the 16 staging files these pass now: `Date/non-iso` and `Date/two-digit-years`, `RegExp/flags`,
  `RegExp/regress-yarr-regexp`, `String/replace-math` and `String/thisv-error`.
- A review with fresh context found three faults, all fixed: `new RegExp("a{600000000,550000000}")` made a RegExp, an ISO
  date with a `-` behind it (`"2000-01-01-"`) was read, and `Array.prototype[Symbol.iterator]` held every method of the
  prototype (55 KB).

Limits:

- `flags` of a proxy is answered for the getter called by itself. `new Proxy(/a/g, {}).flags`, where the getter runs inside
  a [[Get]], still aborts, as before.
- Only a replacement by a text with the flag `g` throws the RangeError of a result that is too long. `replaceAll`, a
  function as replacement and concatenation do not.
- Counts from 10,001 to 2^29, and larger ones of something that can match empty, are refused, as before.
- Open of the 16: two need a second realm (`Date/defaultvalue`, `RegExp/constructor-regexp`), three evaluate 2^24 texts
  (`unicode-braced` twice, `unicode-class-braced`), two need the Unicode tables of `normalize`, two call `split` and
  `replace` of a RegExp with an own `exec` or without `flags`, and `string-upper-lower-mapping` runs out of memory.
