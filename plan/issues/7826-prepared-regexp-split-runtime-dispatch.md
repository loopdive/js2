---
id: 7826
title: "Prepared path: String split with a RegExp dispatches on the realm's own protocol at run time (acorn M1)"
status: done
created: 2026-12-05
completed: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: [7700]
related: [7684, 7700, 7699, 7739, 7849]
# 2026-12-05: allocated by ttraenkler/L7699o (claim-issue --allocate); lead decision: option (a), stacked on #7771.
---

# #7826 — String split with a RegExp: run-time dispatch instead of a whole-program proof

#7771 (#7700) landed on main; this builds on its `regexpReplace`.

## Problem (measured)

Pre-acceptance rehearsal, 2026-12-05: main `52c50749` + #7771 + #7876 + #7881 + #7777, then
`pnpm dogfood:acorn-prepared --self-parse`. The run fails before any check (0/865). `RuntimeError: unreachable` is
raised in `<module-init>__closure_15`, which is acorn's `Parser` constructor at L510.

That function is an abort body: the whole function aborts, not one site in it. The reason is
"dynamic operation String split with a modified RegExp protocol has no Prepared intrinsic". The gap comes from
`src/ir/program/dynamic-string-split.ts`, which emits it when `b.program.objects.defaultRegExpSplit` is false.

The flag is #7849's whole-program syntactic proof `pristineRegExpSplit` in `src/ir/source-plain-objects.ts`.
The proof fails if any source file spells `constructor`, `flags`, `exec`, `source` or a flag name, or calls
`Object.create`. Acorn spells `source` 19×, `flags` 47×, `exec` and `constructor`, and calls `Object.create` 7×,
all on its own objects.

A second run used a probe that replaced the gap with a run-time site abort. With it, acorn completes 865/865.
The only abort body left is `stringToBigInt` (#7772), and the self-parse never reaches the split.

## Implementation Plan

### Target structure (as built)

- **`src/ir/program/dynamic-regexp-test.ts`** (#7771's RegExp protocol module) owns the protocol test:
  - `ownProtocol(b, regexp, unsupported, then, result)`: the `js.object.regexp-global` shadow test, moved out of
    `regexpReplace`. A realm RegExp whose only own property is `lastIndex` uses %RegExp.prototype%'s protocol, which
    no program can change (see "Kernel fixed mark"). `then` receives the global answer; any other own property is the
    named abort.
  - `methodAbort(b, instr, method)`: the one factory for a method's run-time aborts, used by replace and split.
  - `regexpReplace` is rewritten on top of both. It no longer reads `exec`: with %RegExp.prototype% fixed and no own
    `exec`, the read could only answer the realm's. `execDispatch` stays private to `test`, which honours an own
    `exec`.
  - The module's own `Arm` type is dropped for the shared one in `dynamic-value-chains.ts`.
- **`src/ir/program/dynamic-string-split.ts`** keeps its two arms:
  - *branded*: `ownProtocol`, then the realm's `js.object.regexp-split`. SpeciesConstructor is %RegExp%: the
    prototype's `constructor` is fixed, an own one is shadowed, and %RegExp% is identity-only, so its @@species is
    the realm's.
  - *unbranded*: %RegExp.prototype% itself splits on its empty pattern; its `exec` is fixed. A
    `js.object.inherits(separator, %RegExp.prototype%)` test makes an object that inherits @@split, for example
    `Object.create(/a/)`, the named site abort, not a silently wrong string split. Other objects keep the ToString
    split.
- **Retired:**
  - `defaultRegExpSplit` in `source-plain-objects.ts`, `source-dynamic-contracts.ts` and `dynamic-value-kinds.ts`;
  - `pristineRegExpSplit` and the seven imports only it used;
  - the `includeConstructor` parameter and `reflectiveWithoutConstructor` field it alone used
    (`src/shared/intrinsic-prototype-writes.ts`).

### What the run-time test relies on

- %RegExp.prototype% is fixed (#7826): a define, set or delete that would take effect on any of its keys aborts in the
  kernel. Unmodelled keys, @@split among them, already did; the separate static gap for a program that names
  `Symbol` stays ("possible Symbol.split"). The RegExp family's base requirements hold the accessors, so the mark is
  set wherever the family is held.
- %RegExp% is identity-only (`length`, `name`, `prototype`), so its @@species cannot change.
- A realm RegExp whose only own property is `lastIndex` reads `flags`, `exec` and `constructor` from
  %RegExp.prototype%. A prototype swap is refused (`Object.setPrototypeOf`) or aborts (`__proto__`).

### Kernel fixed mark

The realm's RegExp VM reads the flags from the matcher, not through `Get(rx, "flags")`. That holds only while a
program cannot change %RegExp.prototype%'s modelled properties, and the kernel accepted those writes: a `flags` or
`ignoreCase` getter, an `exec` getter or assignment, or `delete RegExp.prototype.global` made split and replace answer
differently from node. #7580's *fixed* mark, so far set only on callable bags, now also applies to plain realm objects.

- **Module.** The kernel already checks the mark where every write passes: the define (`buildBuiltinFunctionDefine`:
  data, accessor and attributes), delete (`buildBuiltinFunctionDeleteOwn`) and own-data write
  (`buildBuiltinFunctionWriteOwn`) roles, and `js.object.set` (`buildSourceObjectSetDefinition`). Each one tests
  the storage that the kernel's `bag` resolves: a function's bag, or a plain object itself. Only the emission
  predicate, `abortWhereFixed` in `builtin-function-property-bodies.ts`, looked at entries alone, and it now asks
  `[...entries, ...objects].some(fixed)`. Every other program write route reaches these roles. Checked: `defineProperty`,
  `defineProperties`, `__defineGetter__`, `[[Set]]` through an alias and through a computed key, and `delete`. Each
  aborts at the write. `Reflect.*`, `Object.assign` and `Object.freeze` on the prototype refuse at compile time.
- **Reuses.**
  - `NativeRealmIntrinsic.fixed` and `holdsFixedProperty`, which `familyObjects` now applies to objects as well as
    entries.
  - `BUILTIN_FIXED_FLAG` and `markObjectFlag`, through one `marks` helper in `realmFamilySeed` that serves entries
    and objects.
  - The `unmodelled` named-abort dispatch (#7739).
  - The catalog row: `fixed: REGEXP_ACCESSORS` on %RegExp.prototype%.
- **Removes.**
  - The entry-only and object-only mark loops in `realmFamilySeed`, now one helper.
  - The `"fixed" in row` probe in `unmodelledIds`, since `NativeBuiltinObject.fixed` now exists.
  - No second check site: the existing bag-level calls were already storage-level, so nothing needed folding.
- **Abort reason.** A write that would take effect on a fixed object traps in
  `<realm>:builtins:unmodelled:%RegExp.prototype%`. This is the same named abort that an unmodelled-key write on
  that identity-only row already hit. Writes of unmodelled keys keep that abort; only the caller frame changes,
  because `defineData` now fires before `findOwn`. A realm with no fixed entry or object emits no check, so its
  bytes are unchanged, and gc/JS-host output does not hold the RegExp family row.
- **Consequence for split and replace.** `RegExp.prototype.exec` and `RegExp.prototype.constructor` can no longer
  change, so split's `constructor` check and replace's and split's `exec` read were removed (see "Target structure").
  The rows that tested them now expect the write abort: #7369's `RegExp.prototype.exec =` row, #7700's `p.exec =` row,
  and this file's `RegExp.prototype.constructor =` row. #7739's two rows that redefined the prototype's `global`
  getter now define it on the instance.
- **Known narrowing (accepted by the project lead, 2026-12-05).** A program that redefines a %RegExp.prototype% flag
  getter, `exec` or `constructor` now aborts at the write. Under #7739 such a program could still be answered
  correctly through [[Get]] for the getters it reads directly. No test262 verdict moves: 15.2.3.6-4-409/585 fail
  before and after with the same named abort. Follow-up: answer these programs instead of aborting, by having the
  realm's split/replace read the flags through [[Get]] and dispatch on `exec` per match, which lifts the fixed mark
  for them. File it as its own issue when a measured program needs it.

### Reuses / removes

- **Reuses:**
  - `identityTest`;
  - `js.object.regexp-global` and its `REGEXP_GLOBAL_ANSWER.shadowed`;
  - `js.object.inherits`;
  - the realm brand `js.object.is-regexp` (what `isRealmRegExp` asks), in place of #7849's separate `has-brand` test, behind one object-kind test;
  - the realm's `js.object.regexp-split`;
  - #7580's fixed mark.
- **Removes:**
  - the whole-program syntactic proof;
  - its two consumer fields;
  - the dead reflective-route flag;
  - replace's private copy of the shadow test and its abort factory;
  - the module-local `Arm` twin.

### Code-quality acceptance

- One shadow test and one abort factory serve replace and split. No twin of `execDispatch`, and no check for a case
  the fixed mark already excludes.
- No function over the budget, no LOC grant, and no new module.
- No parameter that has only one value.

### Correctness acceptance

`tests/issue-7826-prepared-regexp-split-dispatch.test.ts`:

- These cases agree with node:
  - acorn's `this.input.slice(0, n).split(lineBreak).length`, in a program that also spells `source`, `flags`,
    `exec` and `constructor` on its own objects and calls `Object.create`;
  - the captures, `lastIndex` and limit cases of `tests/issue-7369-prepared-string-split.test.ts`.
- These cases are run-time aborts and leave no abort body:
  - at the split site: an own `flags` or `constructor` on the separator, and `Object.create(/a/)` as the separator;
  - at the write (the fixed mark): `RegExp.prototype.exec` or `constructor` replaced, a `flags`, `ignoreCase` or `exec`
    getter defined on the prototype, `split(RegExp.prototype)` after a replaced `exec`, replace after a `flags`
    getter, and `delete RegExp.prototype.global`.
- `tests/issue-7369-prepared-string-split.test.ts`: the three "refuses split when … observed" rows become
  run-time aborts, and the `Symbol.split` row still refuses.

### Bytes

- gc and JS-environment output stays byte-identical: `byte-diff-corpus --corpus sample`.
- Prepared bytes: `check:prepared-bytes` changes for every row that holds the RegExp family, not only for split
  rows: the fixed mark adds its seed and the write checks to any realm holding %RegExp.prototype%. Measured: row 73
  (`return /a/`) is the one row of 805 that differs.
- Acorn: the rehearsal's self-parse gives 865/865 without the probe.

## Result (2026-12-05, head 57ac3d3a = main 46fe4764 + #7826)

- **acorn M1** (`pnpm dogfood:acorn-prepared --self-parse --json`, on #7826 + #7772, which equals this head):
  865/865 checks, the run completes, 0 abort bodies, 0 imports, 5,579 abort sites; 3,674,526 bytes, compile 98.4 s,
  peak RSS 3.87 GB.
- **gc byte A/B** (`byte-diff-corpus --corpus sample`, base main 46fe4764): IDENTICAL, 2,226 binaries.
- **`check:prepared-bytes`**: 1 of 805 rows differs: row 73 (`return /a/`), which holds the RegExp family and so
  gains the fixed mark's seed and write checks; it splits nothing.
- **test262**: the 17 files that write to RegExp.prototype and 26 RegExp.prototype property-descriptor rows keep
  their verdicts on the Prepared path (base vs head).
- **Tests**: `tests/issue-7826-prepared-regexp-split-dispatch.test.ts` 9/9,
  `tests/issue-7369-prepared-string-split.test.ts` 7/7, `tests/issue-7700-string-regexp-replace.test.ts` 7/7,
  `tests/issue-7739-prepared-regexp-source.test.ts` 8/8, `tests/issue-7354-o2-object-values.test.ts` 14/14,
  `tests/issue-3518-native-realm-requirements.test.ts` 25/25, `tests/issue-7739-identity-only-named-abort.test.ts`
  11/11 (each run alone, Node 22).
- **Adversarial review** (fresh context, head 9387dad7): quality goal met, no blocker; its two should-fix items and
  four nits are folded in (a7b6afd0). The first review (d8f5d0fc) found the silent wrong answers that the fixed mark
  now closes.

