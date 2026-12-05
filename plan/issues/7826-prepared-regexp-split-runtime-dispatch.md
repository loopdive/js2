---
id: 7826
title: "Prepared path: String split with a RegExp dispatches on the realm's own protocol at run time (acorn M1)"
status: in-progress
created: 2026-12-05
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

Stacked on #7771 (#7700, branch `claude/inspiring-gates-0vbz2g-7700`), whose `execDispatch` this reuses.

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

### Target structure

- **`src/ir/program/dynamic-regexp-test.ts`** (#7771's RegExp protocol module) owns the run-time protocol test:
  - `execDispatch` (RegExpExec's choice) exists already and is reused unchanged.
  - A new exported `ownProtocol(b, instr, regexp, unsupported, flags, then)` holds the
    `js.object.regexp-global` shadow test. That test is `regexpReplace`'s first step today: an own property
    besides `lastIndex` gives the named abort.
  - `regexpReplace` is rewritten on top of it, so replace and split share one shadow test and one exec dispatch.
  - `execDispatch` is exported.
- **`src/ir/program/dynamic-string-split.ts`** keeps its two arms:
  - *branded*: the shadow test, then SpeciesConstructor's `Get(rx, "constructor")` checked against %RegExp% with
    the existing `identityTest`, then `execDispatch`, whose builtin arm is the realm's `js.object.regexp-split`.
    Each miss is the named site abort.
  - *unbranded*: %RegExp.prototype% itself stays as it is. A new `js.object.inherits(separator,
    %RegExp.prototype%)` test makes an object that inherits @@split, for example `Object.create(/a/)`, the
    named site abort, not a silently wrong string split. Other objects keep the ToString split.
- **Retired:**
  - `defaultRegExpSplit` in `source-plain-objects.ts`, `source-dynamic-contracts.ts` and `dynamic-value-kinds.ts`;
  - `pristineRegExpSplit`;
  - the `includeConstructor` parameter and `reflectiveWithoutConstructor` field it alone used
    (`src/shared/intrinsic-prototype-writes.ts`).

### What the run-time test relies on

These are the invariants #7771's replace already uses (`plan/issues/7700-prepared-string-regexp-replace.md`, "Invariant relied on"):

- The realm's %RegExp.prototype% is identity-only. A program write to a key it does not model aborts in the
  kernel. @@split is not modelled, so it cannot change. The separate static gap for a program that names
  `Symbol` stays as it is ("possible Symbol.split").
- %RegExp% is identity-only (`length`, `name`, `prototype`), so its @@species cannot change.
- A realm RegExp with no own property besides `lastIndex` reads `flags` and `exec` from %RegExp.prototype%.
- The modelled keys a program can still write are `constructor` and `exec`. Both are checked at run time.
  Superseded: %RegExp.prototype% is now fixed, so no modelled key can change; see "Kernel fixed mark".
- The splitter's `exec`, read in the loop, is %RegExp.prototype%.exec. `execDispatch` on `rx` reads the same
  value.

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
  change. The site aborts "… whose exec/constructor the program replaced" are now unreachable for a realm-held
  %RegExp.prototype%. They are left in place, and the follow-up decision on them belongs to the lead. The rows that
  tested them now expect the write abort: #7369's `RegExp.prototype.exec =` row, #7700's `p.exec =` row, and this
  file's `RegExp.prototype.constructor =` row.

### Reuses / removes

- **Reuses:**
  - `execDispatch`;
  - `identityTest`;
  - `js.object.regexp-global` and its `REGEXP_GLOBAL_ANSWER.shadowed`;
  - `js.object.inherits`;
  - the realm's `js.object.regexp-split`.
- **Removes:**
  - the whole-program syntactic proof;
  - its two consumer fields;
  - the dead reflective-route flag;
  - replace's private copy of the shadow test, which moves into `ownProtocol`.

### Code-quality acceptance

- One shadow test and one exec dispatch serve replace and split. No twin of `execDispatch`.
- No function over the budget, no LOC grant, and no new module.
- No parameter that has only one value.

### Correctness acceptance

`tests/issue-7826-prepared-regexp-split-dispatch.test.ts`:

- These cases agree with node:
  - acorn's `this.input.slice(0, n).split(lineBreak).length`, in a program that also spells `source`, `flags`,
    `exec` and `constructor` on its own objects and calls `Object.create`;
  - the captures, `lastIndex` and limit cases of `tests/issue-7369-prepared-string-split.test.ts`.
- These cases are named run-time site aborts and leave no abort body:
  - an own `flags` or `constructor` on the separator;
  - `RegExp.prototype.exec` replaced;
  - `RegExp.prototype.constructor` replaced;
  - `Object.create(/a/)` as the separator.
- `tests/issue-7369-prepared-string-split.test.ts`: the three "refuses split when … observed" rows become
  run-time aborts, and the `Symbol.split` row still refuses.

### Bytes

- gc and JS-environment output stays byte-identical: `byte-diff-corpus --corpus sample`.
- Prepared bytes: `check:prepared-bytes` changes only for rows that hold the RegExp family and split with an
  object separator.
- Acorn: the rehearsal's self-parse gives 865/865 without the probe.
