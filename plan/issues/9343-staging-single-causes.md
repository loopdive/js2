---
id: 9343
title: "test262 staging: Reflect methods by name, Reflect.set as a value, proxies as descriptors, for-in over strings"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [9306, 8166, 8559, 9082, 8129]
---

# #9343 — single causes in test262's staging

## Problem

`staging/` is measured since #9306. The real runner (IR path, standalone) on main 0bdbd0a569, 2026-12-25: 950 of 1,483
files pass, 533 do not. The prepared census (`scripts/ir-census/prepared-census.mts`) names the reason of each:

| Files | Reason |
| ---: | --- |
| 218 | `eval` and `Function` texts (#9221 and the issues around it) |
| 107 | `$262.createRealm()` (#8781, #9218) |
| 19 | `__proto__` as an accessor (#9155, #8903) |
| 6 | `$262.IsHTMLDDA`, which has no meaning without a web page |
| 183 | single causes |

This issue takes the single causes that no open pull request has and that several files share.

## Implementation Plan

1. **`Reflect[name](…)`, `Math[name](…)`** (`source-plain-objects.ts`): only methods the source names were held as values. An
   element access on a plain object of the realm that is no constant key now notes all of its methods, in the survey that
   already collects the named ones.
2. **`Reflect.set` as a value** (`dynamic-builtin-call.ts`): the caller of built-ins read three arguments unless the program
   holds `Atomics`; the Receiver, the fourth, was lost. It reads four where the program holds `Reflect` too.
3. **A proxy as property descriptor** (`dynamic-descriptor-objects.ts`): `ordinaryAttributes` reads its six fields by
   HasProperty and Get, in the order of §6.2.6.5, into an ordinary object, and every define goes on with that. The two
   places that aborted (`describedBy`, `definePropertyOrThrow`) both use it.
4. **`break` in the `finally` of a generator's do-while** (`suspending-state-graph.ts`): the walk branched on a condition that
   nothing reaches, and the compiler stopped with a TypeError. The test of a loop now ends where the walk does.
5. **`for (k in "abc")`** (`from-ast.ts`, `source-plain-objects.ts`): a receiver typed as a string becomes its String object by the
   ToObject the `with` statement has, and the survey holds the String wrapper for it.

Quality: no second reading of a descriptor's fields, no second ToObject. Correctness: the programs of
`tests/issue-9343-staging-single-causes.test.ts` agree with Node.

## Result

RESULT

## Left open

- `Object.setPrototypeOf(o, proxy)`: an object below a proxy is a carrier of its own (#8596), which an object that
  exists cannot become. 8 files.
- for-in over an untyped value that is a string at run time stops, as before; holding String's object for every untyped
  for-in would cost those programs its size.
- A proxied descriptor whose `get` is not callable is asked for `set` before the TypeError; §6.2.6.5 throws first.
