---
id: 8689
title: "Error, RegExp and Date constructed through a value, `new` of a bound built-in, and `localeCompare` on the Prepared path"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: built-in-functions-as-values
goal: ir-full-coverage
sprint: current
related: [8142, 8276, 8297, 8424, 8441, 8593, 7354]
assignee: "ttraenkler/claude-es5"
loc-budget-allow:
  # 2026-12-23 (#8689): one row each for the native string comparison, in the table of the realm callables (+9) and in
  # the list of the native String.prototype methods (+1); the comparison itself is a module of its own.
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# Error, RegExp and Date constructed through a value, `new` of a bound built-in, and `localeCompare` on the Prepared path

ES5 residue cluster `C-builtin-by-value`, 15 files. Measured on main 4d55a254a3 on 2026-12-23 with one program per
construct, compared with node 22.23.5:

| Program | Answer on main |
|---|---|
| `var c = Error.prototype.constructor; new c` (RegExp and String alike) | abort "new on a built-in function the realm holds" |
| `Date.bind(null)(0, 0, 0)`, `RegExp.bind(null, "a")()` | abort "call through a value of a built-in the realm cannot call" |
| `new (Date.bind(null, 1957, 4, 27))`, `new (String.bind(null, 5))` | abort "new on a bound built-in function" |
| `"a".localeCompare("b")` | refused; through a value, the same abort as the call above |
| `toLowerCase`, `trim`, … with an object, array or function as the borrowed receiver | agrees with node |
| the same with a RegExp as the receiver | abort: ToString of a RegExp |

So the borrowed case methods and `trim` already have their rung. Their five files need `RegExp.prototype.toString`,
which [PR 8457](https://github.com/loopdive/js2/pull/8457) (#8424) adds; they are not part of this issue. Nor are
`bind/15.3.4.5-2-8` (Array, #8276) and `bind/15.3.4.5-2-9` (`Date` called as a function answers
`Date.prototype.toString`, which [PR 8379](https://github.com/loopdive/js2/pull/8379) (#8297) adds).

## Implementation Plan

**Held constructors.** `dynamic-held-constructors.ts` already calls and constructs `String`, `Number`, `Boolean` and
`Object` through a value, by the construction each family writes for its own `new`. The list grows by the Error
constructors, `RegExp` and `Date`; nothing about a single family is added.

- `source-plain-objects.ts`: which constructors a value may be. The rule for the wrappers (`wrapperUse`: the name used
  as a value) serves every held constructor. A `constructor` read used as a value, called or constructed holds each
  constructor the program names; one that is only compared (`e.constructor === X`) holds none.

- A program that only reads such a constructor as a value keeps compiling where it names `Symbol`:
  `dynamic-regexp-construction.ts` aborts at an object pattern at run time (IsRegExp reads `@@match` of an object only)
  instead of refusing the program, and a program that has a `Symbol` of its own holds none of the converting
  constructors, as is already done for `concat`.
- `dynamic-array-from.ts`: `Array.from` and `Array.of` construct a held constructor given as `this` by the same
  function; on main `Array.of.call(Number, 5)` answered wrong.

**`new` of a bound built-in.** `constructList` (`dynamic-function-operations.ts`) unwraps the bound function and has
the target and the argument vector; only the built-in's own [[Construct]] is missing. `super(…)` of a built-in parent
already constructs over a vector (`dynamic-builtin-super.ts`).

- `dynamic-realm-construction.ts`: `constructOverList`, moved out of `dynamic-builtin-super.ts`: the one place that
  knows which constructors tell a missing argument from `undefined`. `super` and the bound construction share it.
- `dynamic-function-operations.ts`: `constructList` takes what a built-in target does (`BuiltinConstruct`) instead of
  an abort reason. The type is the one [PR 8578](https://github.com/loopdive/js2/pull/8578) (#8593) introduces for
  `Reflect.construct`, so the two merge into one.

**`localeCompare`.** node compares by ICU's root collation, not by code units (`"a" < "B"`, `"a" < "A"`). The direct
call of the ordinary pipeline compares code units, so it is no algorithm to reuse.

- `src/shared/contracts/root-collation.ts`: the order of the ASCII characters and the block of CJK ideographs.
- `src/runtime/wasmgc/values/string-locale-compare-body.ts`: the comparison, by letter first and by case second.
- `src/ir/program/dynamic-string-locale-compare.ts`: the method's steps, one row in `string-method-algorithms.ts`.
- A character without a known weight, two different ideographs at the deciding place, or a `locales` or `options`
  argument is a named abort. Equal strings are 0 whatever they hold.

Acceptance:

- the target files that need no other open PR pass, and none of 200 neighbouring files is lost;
- every probe agrees with node or stops at a named refusal or abort;
- the JS-host lane's and the ordinary standalone pipeline's output stays byte-identical;
- quality: no new per-constructor branch outside `constructOverList`, no second copy of an argument-count test, no
  function over 300 lines.

## Result

Test262 and the emit identity were measured on 2026-12-23 on this branch at main e947ba8356; the gates and tests ran at
fd88d2b862, after which only the survey of `source-plain-objects.ts` was fitted to #8659.

- Test262, `TEST262_COMPILER_PATH=ir`, standalone, 849 files: of the 15 files of the cluster 8 pass, 2 of which passed
  before. The 6 new ones failed in the run of 2026-12-22: `Error/prototype/constructor/S15.11.4.1_A1_T2`,
  `Function/prototype/bind/S15.3.4.5_A5`, `RegExp/prototype/S15.10.6.1_A1_T2` and `String/prototype/localeCompare/`
  `15.5.4.9_3`, `S15.5.4.9_A1_T1`, `S15.5.4.9_A1_T2`.
- The other 7 wait for the pull requests named above: #8424 (5 files), #8276 and #8297 (1 each).
- All 471 sampled files that passed in the full run of 2026-12-21 still pass.
- `prove-emit-identity.mjs` against main: all 210 emits of the ordinary standalone, WASI and linear targets are
  identical.
