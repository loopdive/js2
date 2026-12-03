---
id: 7739
title: "Prepared path: RegExp.prototype source, flag getters and flags as native accessors of the realm (acorn lineBreakG)"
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

## Scope widened (lead, 2026-12-03)

acorn M1 also traps on `.flags` and `.global`. The getter mechanism of steps 1–3 is extended:

- **Flag getters.** The eight flag getters `hasIndices`, `global`, `ignoreCase`, `multiline`, `dotAll`, `unicode`,
  `unicodeSets` and `sticky` (§22.2.6.x) use the same body builder as `source`, with different operands. A realm
  RegExp answers its flag's bit from the matcher's flags word, as a realm boolean. %RegExp.prototype% answers
  `undefined`. Any other receiver throws a TypeError.
- **`flags`.** `flags` (§22.2.6.4) runs the spec algorithm exactly. It reads the eight keys on `this` through the
  kernel's [[Get]], applies the realm's ToBoolean, and appends the flag of each truthy one, so an own or redefined
  flag property is honoured. A receiver that is not an object throws a TypeError.
- **Named abort (general kernel change, its own commit).** An own-key miss on any identity-only realm entry or object
  now ends in a function named for that row, `<realm>:builtins:unmodelled-own-key:<catalog id>`. That covers the
  constructors, %RegExp.prototype%, %Date.prototype% and the global object. It replaces a bare `unreachable` inside
  `builtins:findOwn`.
- **`lastIndex`.** It is an own data property and already worked; the test now covers it.

## Deviations

- **Step 2.** The kernel takes the supplied functions as one dependency, `NativeBuiltinFunctionDependencies.algorithms`
  (by catalog id, `(this) -> value`). An entry with one gets an `algorithm` body of `this → call <handle>`. The lifted
  transport is unchanged.
- **Step 3.** The getters have their own resource, `native-realm-regexp-accessors.ts`, apart from the RegExp object
  resources, and are reserved for the getters the realm holds.
  - A realm can hold the family without creating a RegExp (`RegExp.prototype.source` alone), and then no carrier
    exists. `buildRegExpAccessorBody` takes the RegExp arm as an optional operand and leaves it out in that case.
  - The prototype test is the kernel's SameValue. The TypeError reuses the kernel's "incompatible native builtin
    function" literal.
  - `flags` has its own builder, `buildRegExpFlagsBody`, because its shape differs: any object, read through [[Get]].
    Its ToBoolean is `realmToBooleanDefinition`, which this change exports from `native-source-objects.ts`, so the
    source-object adapters and `flags` share one definition. A realm where both are present holds two filled copies
    of that function.
  - The flag characters and bits are one table, `RE_FLAG_BITS` in `regexp-bytecode.ts`. It replaces the private copy
    in `construction.ts`.
- **Step 1.** The request side needed no validation change beyond the type (`set?`). An absent setter is the realm's
  `undefined` in `realm-family-bodies.ts` `value()`. `familyObjects` used to hard-code "no accessor on a family
  object". It now seeds one wherever its getter is held.
- **Step 4.** The escape runs as planned, as `__regexp_escape_source(regexp) -> regexp` (reserved by the pattern
  compiler, called as the driver's `afterCreate`), and rewrites field 4 in place. It has two walks: a count, then a
  write.
- **Named abort: frame, not site table.** The named abort is identified by the trap's innermost frame, not by
  `js.value.unsupported_at`'s site table. That table is minted during IR lowering (`AbortBodies.site`), and the
  kernel is built later, in the backend. Recording kernel rows there needs plumbing from the realm back into the IR's
  site table. That is not done here. The frame names the catalog row but not the key, which is a run-time value. The
  census's `renderHostError` prints the frame.
- **BigInt rows skipped.** The lead's rows `BigInt.call(null, "7")` and `String(BigInt)` are not tested. BigInt is
  not in the realm catalog at this base. Both programs throw a ReferenceError that a `catch` sees, where node returns.
  That is a wrong answer, but it is not a kernel trap and is outside this change.
- **Tests.** `tests/issue-7689-prepared-regexp-values.test.ts` asserted that `/a/.source` traps. That row is gone.

## Result

Commits on `claude/inspiring-gates-0vbz2g-7739-impl`, base #7699 at `61e22f63`:

| Commit | What |
| --- | --- |
| `45ef6988` | `source` getter, escape at construction |
| `0d304552`, `627f8574` | merges of #7699 (`6b993f72`, `61e22f63`) |
| `fd6ae92c` | named abort for an identity-only own-key miss, a kernel-only commit |
| `23b0c506` | flag getters and `flags` |

Files against `61e22f63` (`git diff --numstat`, lines added/removed):

| File | +/- | What |
| --- | --- | --- |
| `src/runtime/wasmgc/values/regexp-pattern-compiler/escape.ts` | +149 (new) | EscapeRegExpPattern at run time |
| `src/runtime/wasmgc/values/regexp-accessor-bodies.ts` | +120 (new) | `buildRegExpAccessorBody` (source and flag getters), `buildRegExpFlagsBody` |
| `src/backend/wasmgc/resources/native-realm-regexp-accessors.ts` | +118 (new) | reserve/fill of the held getters and `flags`' ToBoolean |
| `src/runtime/wasmgc/values/builtin-function-property-bodies.ts` | +50/-2 | `abortUnmodelledKey` |
| `src/backend/wasmgc/resources/native-builtin-functions.ts` | +38/-3 | `algorithms`; one named abort per identity-only row |
| `src/runtime/contracts/native-realm-catalog.ts` | +45/-4 | `accessor(…, set?)`; the 10 getters and their rows |
| `src/backend/wasmgc/resources/native-source-objects.ts` | +18/-9 | `realmToBooleanDefinition` exported |
| `src/backend/wasmgc/program/native-realm.ts` | +19 | wiring |
| `src/backend/wasmgc/resources/native-regexp-pattern-compiler.ts` | +17/-1 | escape reserve/fill; `afterCreate` |
| `src/runtime/wasmgc/values/builtin-function-bodies.ts` | +14/-7 | `supplied`, `unmodelledAbort` on an entry |
| `src/runtime/wasmgc/values/realm-family-bodies.ts` | +14/-5 | getter-only accessor; `unmodelledAbort` on an object |
| `src/runtime/contracts/regexp-bytecode.ts`, `.../construction.ts` | +13/-22 | one `RE_FLAG_BITS` table |
| `src/backend/wasmgc/program/native-realm-families.ts`, `native-realm-literals.ts` | +15/-6 | accessors on family objects; `"(?:)"` |
| `src/backend/wasmgc/resources/native-builtin-function-requests.ts`, `native-realm-regexp.ts`, `src/ir/program/native-realm-requirements.ts` | +7/-5 | `set?`; `matcher` exposed; the getters in the family's `base` |
| `scripts/compiler-boundaries.json` | +19/-1 | the three new src files, `clean` |
| `tests/issue-7739-prepared-regexp-source.test.ts` | +85 (new) | 5 batched tests |
| `tests/issue-7739-identity-only-named-abort.test.ts` | +27 (new) | 5 rows, the frame pinned |
| `tests/helpers/prepared-node-agreement.ts` | +4/-3 | `abortsAtRunTime` answers the innermost frame |
| `tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-7689-prepared-regexp-values.test.ts` | +23/-6 | the catalog rows; `/a/.source` no longer traps |

No new arm under `src/ir/` reads a RegExp accessor. Every getter is called through the kernel's ordinary [[Get]]
accessor path. No function added is over 80 lines, and no LOC or function-budget grant was needed.

Tests (2026-12-03, head `23b0c506`), 83/83 across:

| Suite | Result |
| --- | --- |
| `issue-7739-prepared-regexp-source` | 5/5 |
| `issue-7739-identity-only-named-abort` | 5/5 |
| `issue-7699-prepared-regexp-constructor` | 8/8 |
| `issue-7715-prepared-regexp-exec` | 4/4 |
| `issue-7689-prepared-regexp-values` | 6/6 |
| `issue-7369-native-regexp-vm` | 9/9 |
| `issue-7364-prepared-named-refusals` | 10/10 |
| `issue-3518-native-realm-requirements` | 25/25 |
| `issue-3518-native-string-error-resources` | 11/11 |

The last `-source` test failed once on a type diagnostic (`unicodeSets` is absent from the type check's lib). After
the fix (a computed key), both 7739 files were re-run together: 10/10.

On the kernel commit, `issue-3518-native-realm-wrapper-storage`, `-object-realm-algorithm-bodies` and
`issue-7350-b3b0-wrapper-catalog` pass 253/253. Five 3518 suites fail the same 46 tests as on the f5ffc019 base (the
failure lists diffed equal): `native-object-realm-declarations`, `-native-builtin-functions`,
`-native-realm-object-layouts`, `-native-realm-source-integration`, `-builtin-request-literal-authentication`.

Gates: the full chain passes (loc ×2, with `LOC_GATE_BASE` = origin/main `658d7dbd`; func; coercion; oracle;
dead-exports; compiler-boundaries inventory; import-cycles; typecheck), and `biome lint src tests` is clean.

Bytes, head `23b0c506` against a base tree at `61e22f63`:

- `scripts/byte-diff-corpus.mts --compare --corpus sample`: IDENTICAL, 0 rows differ (default 2,212 compiled + 493
  failing on both, wasi 14 + 12).
- `--corpus regexp`: IDENTICAL, 0 rows differ, 6,478 identical binaries (default 2,159 + 532, standalone 2,160 + 531,
  wasi 2,159 + 532).
- `npm run -s check:prepared-bytes` (804 programs): 3 rows differ, and each one holds what the change touches.

  | Row | Program | Why it changed |
  | --- | --- | --- |
  | 73 | `function k() { return /a/; } k();` | holds the RegExp family: the getters, their entries, the accessors |
  | 530 | `try { var a = [1]; a[5] = 2; } …` | holds identity-only %Array%: its named abort |
  | 582 | `function h(v) { return new Number(1) == v; } h(1);` | holds identity-only %Number%: its named abort |

Not done or open:

- The adversarial review by a fresh-context agent has not run. This session had no agent-spawn tool.
- A named abort shows up in the trap's frame, not in `__js_value_unsupported_site`. See Deviations.
- The BigInt rows were skipped. See Deviations.
- `Object.getOwnPropertyDescriptor(RegExp.prototype, "source").get.call(r)` still ends at a bare `unreachable`. See
  Follow-up.
- %RegExp.prototype%'s other keys (`toString`, `compile`, `exec`'s Symbol-keyed siblings) end at the named abort
  `…:unmodelled-own-key:%RegExp.prototype%`.
