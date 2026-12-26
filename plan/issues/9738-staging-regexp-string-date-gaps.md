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
- **`replace`** (`realm-regexp-replace.ts`): an append beyond a string's longest length throws the RangeError, and the
  buffer never grows beyond it.
- **Older names** (`method-aliases.ts`): one table names `trimLeft`, `trimRight` and `toGMTString`.
  The rows of the realm and the survey of methods held as values (`builtinMethodName`) read it.
- **`X.prototype[key]`** with a computed key may read any method of that prototype, so the realm holds them all as values,
  as #9343 does for `Reflect[key]`.
- **`X.prototype.constructor`**, by name or a computed key, counts as a read of `X` as a value.

**Acceptance criteria.** Correctness: every program above agrees with node; no test262 file of Date, RegExp or String is
lost. Code quality: one reader for all date texts, one table of aliases, one constant for both RegExp compilers.
