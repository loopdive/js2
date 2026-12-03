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

Measured 2026-12-03 on this branch: `Object.getOwnPropertyDescriptor(RegExp.prototype, "source").get.call(r)` ends
at a bare `unreachable` with no abort site recorded, so it gives a trap and never a wrong answer. Reading through the
accessor (`r.source`), and reading the getter's `name` and `length`, agree with node.

## Deviations

- **Step 2.** The kernel takes the supplied functions as one dependency, `NativeBuiltinFunctionDependencies.algorithms`
  (by catalog id, `(this) -> value`). An entry with one gets an `algorithm` body of `this → call <handle>`. The
  lifted transport (`buildBuiltinFunctionLiftedDefinition`) is unchanged, and so is every entry without one.
- **Step 3.** `reserveNativeRealmRegExpAccessors` reserves the getter apart from `reserveNativeRealmRegExpResources`.
  A realm can hold the family without creating a RegExp (`RegExp.prototype.source` alone), and then no carrier
  exists. The builder (`regexp-accessor-bodies.ts`) takes the RegExp arm as an optional operand, `{ carrier, read }`,
  and leaves it out in that case. The prototype test is the kernel's SameValue. The TypeError reuses the kernel's
  "incompatible native builtin function" literal, so no new message is added. `"(?:)"` joins the realm literals
  wherever the getter is held (`native-realm-literals.ts`).
- **Step 1.** The request side needed no validation change beyond the type (`NativeBuiltinPropertyValue.set?`). An
  absent setter is the realm's `undefined` in `realm-family-bodies.ts` `value()`, which the kernel's accessor define
  normalises to an absent half. `familyObjects` used to hard-code "no accessor on a family object". It now seeds one
  wherever its getter is held.
- **Step 4.** The escape runs as planned, as `__regexp_escape_source(regexp) -> regexp` (reserved by the pattern
  compiler, called as the driver's `afterCreate`), and rewrites field 4 in place. It has two walks: a count, then a
  write. LineTerminators are spelled as `source.ts` spells them, including the 6-unit ` ` and ` `.
- **Tests.** `tests/issue-7689-prepared-regexp-values.test.ts` asserted that `/a/.source` traps. That row is gone:
  the read now answers.

## Result

Files (lines added/removed, `git diff --numstat`):

| File | +/- | What |
| --- | --- | --- |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/escape.ts` | +149 (new) | EscapeRegExpPattern at run time: `escapeWalk` plus the body builder |
| `src/runtime/wasmgc/values/regexp-accessor-bodies.ts` | +44 (new) | the parameterised getter body (RegExp arm, prototype answer, TypeError) |
| `src/backend/wasmgc/resources/native-realm-regexp.ts` | +51/-2 | `reserveNativeRealmRegExpAccessors`; `matcher` exposed on the RegExp resources |
| `src/backend/wasmgc/resources/native-regexp-pattern-compiler.ts` | +18/-2 | reserve/fill of the escape; `afterCreate` calls it |
| `src/backend/wasmgc/resources/native-builtin-functions.ts` | +10/-3 | the `algorithms` dependency, its check, `supplied` on the entry operands |
| `src/runtime/wasmgc/values/builtin-function-bodies.ts` | +12/-7 | `supplied` on an entry; the algorithm body calls it |
| `src/runtime/wasmgc/values/realm-family-bodies.ts` | +12/-5 | a getter-only accessor's setter is `undefined` |
| `src/backend/wasmgc/program/native-realm.ts` | +14/-1 | reserve, inventory and fill wiring |
| `src/backend/wasmgc/program/native-realm-families.ts` | +8/-5 | accessors on family objects; optional setter |
| `src/backend/wasmgc/program/native-realm-literals.ts` | +7/-1 | `"(?:)"` |
| `src/backend/wasmgc/resources/native-builtin-function-requests.ts` | +2/-2 | `set?` |
| `src/runtime/contracts/native-realm-catalog.ts` | +27/-4 | `accessor(name, get, set?)`, the getter row, `source` modelled, ids |
| `src/ir/program/native-realm-requirements.ts` | +4/-2 | the getter in the RegExp family's members and `base` |
| `scripts/compiler-boundaries.json` | +13/-1 | the two new files, `clean` |
| `tests/issue-7739-prepared-regexp-source.test.ts` | +50 (new) | 3 batched tests |
| `tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-7689-prepared-regexp-values.test.ts` | +14/-6 | the new catalog row; `/a/.source` no longer traps |

No new arm under `src/ir/` reads `source`. The getter is the kernel's ordinary [[Get]] accessor call. No function
added is over 80 lines (`buildRegExpEscapeSourceBody` is 47 and `escapeWalk` 35). No LOC or function-budget grant
was needed.

Tests (2026-12-03, this branch): `issue-7739-prepared-regexp-source` 3/3,
`issue-7699-prepared-regexp-constructor` 8/8, `issue-7715-prepared-regexp-exec` 4/4, `issue-7689-prepared-regexp-values`
6/6, `issue-7369-native-regexp-vm` 9/9, `issue-7364-prepared-named-refusals` 10/10,
`issue-3518-native-realm-requirements` 25/25, `issue-3518-native-string-error-resources` 11/11,
`issue-3518-native-realm-wrapper-storage` 24/24,
`issue-3518-object-realm-algorithm-bodies` 214/214, `issue-7350-b3b0-wrapper-catalog` 15/15. Five suites fail the
same 46 tests on the base tree `f5ffc019`, the same set (diffed) and not caused here:
`issue-3518-native-object-realm-declarations`, `-native-builtin-functions`, `-native-realm-object-layouts`,
`-native-realm-source-integration` and `-builtin-request-literal-authentication`.

Bytes, against a base tree at `f5ffc019`:

- `scripts/byte-diff-corpus.mts --compare`, `--corpus sample`: IDENTICAL, 0 rows differ (default 2,212 compiled + 493
  failing on both, wasi 14 + 12).
- `--corpus regexp`: IDENTICAL, 0 rows differ, 6,478 identical binaries (default 2,159 + 532, standalone 2,160 + 531,
  wasi 2,159 + 532).
- `npm run -s check:prepared-bytes` (804 programs): 1 row differs, row 73 (`function k() { return /a/; } k();`). It
  holds the RegExp family, so it now also holds the getter entry, `__realm_regexp_source` and the `source` accessor.
  The other 803 are identical.

The corpora ran before a last refactor that split `escapeWalk` out of the body builder and dropped two
`structuredClone`s. Three probe programs that exercise the escape and the getter compile to the same sha256 before
and after it.

Not done or open:

- The adversarial review by a fresh-context agent has not run. This session had no agent-spawn tool.
- Calling the getter through `Function.prototype.call`
  (`Object.getOwnPropertyDescriptor(RegExp.prototype, "source").get.call(r)`) is the run-time abort (bare
  `unreachable`), seen in a probe. It falls under the follow-up above. Reading through the accessor and reading the
  getter's `name`/`length` agree with node.
