---
id: 8045
title: "Prepared IR path: a for-in over the standalone Script's global object"
status: done
sprint: current
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, runtime
goal: ir-full-coverage
parent: 7609
related: [7609, 7372, 7363, 7816, 8004]
assignee: "ttraenkler/claude-7796"
loc-budget-allow:
  # 2026-12-16: one line, the for-in row's `storedOwnKeys` operand beside its `ownKeys`; the row is the
  # only place the for-in body takes its kernel operands, so moving it elsewhere would split that row.
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8045 — a for-in over the standalone Script's global object

Rebuilds Codex draft PR #7796 ("enumerate declarations of a sealed Script global") on current main. The draft's
proof assumed a sealed global object with no stored keys, whose keys came from a list it re-derived from the
unelided Script text. Main now stores Script `var`s the program reads through the global object, the properties
undeclared writes create (#7372 slice 3) and global eval `var`s (#7363) on that object, so the draft could not be
merged as written (2026-12-09 shepherd comment on #7796).

## Problem

`for (var k in this)` on the standalone Prepared path aborts at run time in the kernel's `ownKeys`
(`builtins:unmodelled:%GlobalObject%`): the global object is an identity-only row, so its own keys are unknown.
`tests/issue-7609-global-object-for-in.test.ts` (the draft's test file): 7 of 16 rows fail on main `a68dffe52f1`.
The four ES5 `S10.2.3_A2.1_T1..T4` rows fail for this reason.

## Implementation Plan

Target structure (code quality criterion: no new list of what the plan already holds, no duplicated name sets,
the walk change confined to one helper beside the existing for-in body):

1. **Declared keys from the existing Script model.** `scriptGlobalDeclarationKeys`
   (`src/frontend/eval/declaration-names.ts`) gives GlobalDeclarationInstantiation's creation order (top-level
   functions by last declaration, then VarDeclaredNames) by reusing `foldedEvalDeclarationNames`; undefined where an
   Annex B block function can add a key. `scriptVarProperties` (`src/ir/script-var-properties.ts`) exposes it as
   `declaredIn` for a Script goal, and the startup plan records it as `declaredProperties` beside
   `createdProperties`. Main's F0 elision already keeps every `var` once `this` escapes as a value, so no source text
   is retained (the draft's `script-declaration-source.ts` and re-parse are dropped).
2. **Name sets in the shared contract.** `src/shared/contracts/provided-global-name.ts` gains
   `PROVIDED_GLOBAL_NAMES`, `STANDALONE_ABSENT_GLOBAL_NAMES` (`$262`, `print`, `self`, `window`, `global`,
   `Temporal`: names a standalone module never puts on its own global object) and the `GlobalObjectEnumeration`
   type. The draft's parallel `global-value-names.ts` is not added.
3. **Description.** `globalObjectEnumeration` (`src/ir/program/builtin-prototype-keys.ts`) classifies the keys a
   for-in cannot read from storage: `declared` and `hidden` (provided and realm globals, minus the absent and unheld
   names); none where a declaration names a hidden global. The draft's "uncertain" names are dropped: the standalone
   global object lives inside the module, so no embedder can add a property to it. `native-realm-requirements.ts` issues it only for one startup Script whose program holds the global
   object and uses `js.object.for-in-keys`; it flows to the global object's kernel row like `createdProperties`.
4. **Kernel.**
   - The enumerated global joins `partialObjectShapes`: its prototype link is known and its storage misses only the
     listed keys, so a read or `in` of any other key continues to Object.prototype.
   - `has` answers a declared key, or a hidden key not yet stored, present.
   - A `storedOwnKeys` function (the `ownKeys` body without the identity-only refusal) is reserved only for such a
     realm.
5. **Walk.** `buildForInKeysDefinition` takes its per-level key list from `globalLevel`. At the global object it
   lists the declared keys, marks the hidden ones seen, then walks the stored keys, which include created and
   eval-instantiated properties in creation order. It aborts where the order is not proven: a stored array-index
   key (it would precede the declared keys) and the global object reached as a prototype rather than as the
   receiver.
   `ownKeys` itself still refuses the global object, so `Object.keys(this)`, `getOwnPropertyNames(this)` and
   integrity operations keep their run-time abort.

Acceptance: the draft's 16 rows pass on the Prepared path, with the `dynamicGlobalWrite` refusal row replaced by
agreement rows (main now models that write as a created property). An ES5 for-in/global subset shows no
pass→fail. JS-host (`gc`) output stays byte-identical.

## Result

- `tests/issue-7609-global-object-for-in.test.ts`: 17/17 pass, including created-property, deletion, `in`,
  inherited-read and host-name probes (`var print` and an inherited `window` enumerate as in node).
- Updated agreements: `tests/issue-7609-a1-global-object.test.ts` and
  `tests/issue-7923-forin-wrapper-constructors.test.ts`. They used to assert the abort and now agree with node.
- node oracle: a fresh realm in its own process (`scriptRealmOut`). The vitest worker's realms carry an enumerable
  `gc`.
- ES5 subset, 400 files (2026-12-16): 300 own-for-in files (all `S10.2.3`/global ones included), 60 global-object
  files and 40 `propertyHelper` files, IR path, standalone, honest oracle.
  - main `6d7ca8d0be6` (same `src/` as base `a68dffe52f1`): 333 pass. Branch: 339 pass.
  - 0 pass→fail. 6 fail→pass: `S10.2.3_A2.1_T1..T4`, `S12.2_A9`, `S15.1.1.1_A4`.
- Adversarial review (fresh-context code-review, high): 7 findings, all fixed. Stored hidden keys (`JSON`) are no
  longer treated as fixed; `this[0]=1` and the global reached as a prototype abort; `console` is hidden; the
  uncertain-name model is gone; TS ambient, namespace and enum declarations refuse the description; a created key
  that is also declared no longer fails validation. The subset was re-run after the fixes with the same result.
- Cost: on 303 of the 350 subset files with a binary on both sides, the binary grows by a median 6.7 KB (range
  4.4–9.3 KB). The cause is the ~75 hidden global names, which become literals and compares in the for-in walk, in
  `has` and in the shape's own-miss check. Any program that holds the global object and has a for-in (the harness
  has one) pays it.
- JS-host and ordinary standalone binaries of three for-in/loop probes are byte-identical to main.
