---
id: 7739
title: "Prepared path: RegExp.prototype.source as a native accessor of the realm (acorn lineBreakG)"
status: in-progress
created: 2026-12-03
updated: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7699]
related: [7684, 7699, 7715, 7689]
# 2026-12-03: id reserved for ttraenkler/L7699o by the lead; split out of #7699 (lead decision 06:32Z).
---

# #7739 — `RegExp.prototype.source` on the Prepared path

Stacked on #7699 (branch `claude/inspiring-gates-0vbz2g-7699`, head `9a8a6956`).

## Problem (measured)

2026-12-03, base `891c7241` (#7715 + #7698), strict Prepared entry, standalone. `var lb = /a/; var s = lb.source;`
compiles and traps `unreachable` at run time in `builtins:findOwn` ← `builtins:lookup` ← `builtins:get` ←
`js.object.get`; no abort site is recorded. `lb.lastIndex` (own data property) returns. acorn L243
`var lineBreakG = new RegExp(lineBreak.source, "g")` is on M1's path.

Cause (read from the code, `file:line` on the base):
- %RegExp.prototype% is identity-only; its modelled keys are `constructor`, `exec`, `test`
  (`native-realm-catalog.ts` `regexpRows`), so the seed marks it `BUILTIN_IDENTITY_ONLY_FLAG`
  (`realm-family-bodies.ts` ~176) and `findOwn` on a miss runs `abortUnknownOwnMiss`, a bare `unreachable`
  (`builtin-function-property-bodies.ts` ~105–146).
- The legalization sends every object-receiver key but `__proto__` to `js.object.get`
  (`dynamic-member-access.ts` ~307, ~325), so nothing refuses first.
- The kernel already calls built-in getters on [[Get]] (`buildAccessorCall` → `callVector` → `entry.algorithm`,
  `builtin-function-property-bodies.ts` ~203–250), but an entry's algorithm is fixed per behaviour, and `native`
  compiles to `unreachable` (`builtin-function-bodies.ts` ~351–362). The catalog's `accessor()` requires a setter.
- A run-time constructed RegExp (#7699) stores the RAW pattern in matcher field 4 (driver), a literal stores
  EscapeRegExpPattern's text (`literal-table.ts` ~36).

## Implementation Plan

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): `accessor(name, get, set?)` with an optional
   setter (absent → `undefined`); %RegExp.prototype% gains `accessor("source", "%get RegExp.prototype.source%")`
   and the getter's `callable` row (`native`, length 0, name `get source`); `source` joins the prototype's
   modelled keys. Downstream, an absent setter is `undefined` in `realm-family-bodies.ts` `value()` and in the
   request validation (`native-builtin-function-requests.ts`).
2. **Kernel: a family-supplied algorithm.** A built-in entry may carry an algorithm function handle a family
   resource supplies; its lifted body is `this` → `call <handle>`. One parameterised path in
   `native-builtin-functions.ts` / `builtin-function-bodies.ts`, no per-getter behaviour.
3. **Getter body** (new `src/runtime/wasmgc/values/regexp-accessor-bodies.ts`, reserved and filled in
   `src/backend/wasmgc/resources/native-realm-regexp.ts`): `__realm_regexp_source(this)`: a realm RegExp (the
   `isRegExp` `ref.test`) → matcher field 4; `this` is %RegExp.prototype% → `"(?:)"`; else `builtinTypeError`. The
   builder takes the matcher field and the prototype answer as operands, so the flag getters reuse it later.
4. **Escape at construction.** A context-free Wasm EscapeRegExpPattern body
   (`src/runtime/wasmgc/values/regexp-pattern-compiler/escape.ts`, the run-time twin of
   `src/regexp-compiler/source.ts`: `/` outside a class → `\/`, LF/CR/U+2028/U+2029 → `\n`/`\r`/` `/` `,
   `""` → `(?:)`), applied in #7699's `__realm_regexp_construct` through the driver's `afterCreate` (field 4 is
   mutable). Invariant: field 4 holds EscapeRegExpPattern(P) for every realm RegExp, so the getter is a field read.
   Idempotent, so `new RegExp(lb.source)` keeps the literal's text. The legacy driver use passes `afterCreate`
   unchanged (legacy bytes identical; legacy's missing escape stays as it is).
5. **Requirements** (`src/ir/program/native-realm-requirements.ts`, RegExp family): the getter joins `base` (the
   prototype's modelled keys are static, so it is always held) and `NATIVE_VALUE_INTRINSICS`; update and RUN
   `tests/issue-3518-native-realm-requirements.test.ts`.

### Reuses / removes

Reuses the kernel's accessor seeding and [[Get]] getter call, `isRegExp`'s test, `builtinTypeError`, the #7699
construct path. Removes the need for any IR special case for `source` (none is added).

### Code-quality acceptance

- One getter path through the kernel; no member-read arm for `source` in `src/ir/`.
- The getter builder is parameterised (field, prototype answer); the escape is one builder.
- No function over 80 lines added; no file past its LOC budget without a dated grant the review accepts.
- New files in `scripts/compiler-boundaries.json`.

### Correctness acceptance

`tests/issue-7739-prepared-regexp-source.test.ts` against node: acorn L242–243
(`new RegExp(lineBreak.source, "g")` then `.exec` / `lastIndex`); `/a\/b/.source`; `new RegExp("a/b").source`;
`new RegExp("").source`; `new RegExp("\n").source`; `RegExp.prototype.source === "(?:)"`;
`Object.create(/a/).source` throws a TypeError; a program redefining `source` on an instance reads its own.
`check:prepared-bytes` changes only for programs holding the RegExp family; gc/standalone corpora 0 rows.

Size: ~340 changed lines (planner's estimate, not measured).

## Follow-up (own issue)

The identity-only silent trap is general: any unmodelled key reached through %RegExp.prototype% or
%Date.prototype% (`flags`, `global`, `toString`, inherited `hasOwnProperty` per a reading of the code, not measured)
hits `abortUnknownOwnMiss` without a site. Route that abort through `js.value.unsupported_at` and let complete rows
prove their own misses (generalise `provenOwnMisses`). The boolean flag getters reuse step 2–3's mechanism.
