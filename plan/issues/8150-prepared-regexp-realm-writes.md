---
id: 8150
title: "Prepared IR path: %RegExp% modelled whole, %RegExp.prototype% writable behind a guard, for-in over partial prototypes"
status: done
completed: 2026-12-18
assignee: ttraenkler/regexp
created: 2026-12-18
updated: 2026-12-19
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: regexp
goal: ir-full-coverage
sprint: current
related: [7699, 7739, 7807, 7826, 8045, 8138, 7354]
loc-budget-allow:
  # 2026-12-18 (#8150): the `guarded` field's doc (the `fixed` doc shrinks by the RegExp clause it loses) and the
  # comment on %RegExp%'s whole row; 2026-12-19 (review fix): the legacy RegExp statics' rows (~25 lines, the list
  # and its getter/setter rows). All are row data the catalog owns; moving `regexpRows` out needs the catalog's
  # private row builders exported (same constraint as #8136's grant).
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8150 — %RegExp% and %RegExp.prototype% as ordinary realm objects on the Prepared path

## Problem (measured)

2026-12-18, base `8fabe1580` (origin/main), `prepared-census.mts --harness real`, family list of 45 files (the 33
ES5 files whose trap frame ends in `builtins:unmodelled:%RegExp%` / `%RegExp.prototype%` in the ES5 census of
`da995e6f`, plus the other ES5 RegExp refusals): **0 pass**.

- `%RegExp%` was an identity-only row (`identityOnly: [length, name, prototype]`), although those three and
  @@species are all its own properties: a read of any other key (`RegExp[property]` in intl402's `testIntl.js`,
  which every intl402 file includes) aborted in `findOwn`.
- `%RegExp.prototype%` was `fixed`: every define, effective [[Set]] or delete on it aborted, even of a key the IR
  never folds (`Object.defineProperty(RegExp.prototype, "prop", …)`, `delete RegExp.prototype.ignoreCase`).
- A for-in reaching `%RegExp.prototype%` (any `for (p in regexp)`, `verifyProperty`) aborted in the kernel's
  `ownKeys`: the object is a partial shape (Annex B `compile` and unheld members are not stored).

## Implementation Plan

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): `%RegExp%` drops `identityOnly` (its row lists
   every own key). `%RegExp.prototype%`'s `fixed` becomes a new field `guarded`: the IR still answers its flags,
   `exec` and `constructor` from the matcher (#7826 `ownProtocol`), but a write takes effect.
2. **Guard mark** (`builtin-function-layouts.ts` `BUILTIN_GUARDED_FLAG`): the seed marks a guarded object
   (`realm-family-bodies.ts`, next to the fixed mark); the one write hook that aborted on fixed storage becomes
   `beforeEffectiveWrite` (`builtin-function-property-bodies.ts`), which also clears the guard mark; the RegExp VM's
   gate `__realm_regexp_global` (`realm-regexp-replace.ts`) answers `shadowed` once %RegExp.prototype%'s mark is
   clear, so replace/split take their existing run-time abort instead of a stale answer. The gate also answers for
   %RegExp.prototype% itself (not global while intact), so split's arm for it (`dynamic-string-split.ts`) runs
   through the same `ownProtocol` instead of assuming the protocol unchanged. `holdsFixedProperty`
   becomes `holdsMarkedProperty(row, mark)` (`native-realm-families.ts`), no second predicate.
3. **For-in over a partial prototype** (`own-key-walk-bodies.ts` `shapeLevel`): at a `partialObjectShapes` row
   not seeded whole, mark its hidden keys seen (built-in properties, non-enumerable by §18) and list its stored
   keys through the kernel's existing `storedOwnKeys` (#8045), now reserved where the program takes for-in
   snapshots (`forInKeys` requirement) and holds a partial shape. `globalLevel` takes the non-global list as a
   parameter instead of hard-coding `ownKeys`.

Reuse: `clearObjectFlag`, `markObjectFlag`, `objectFlags`, the `storedOwnKeys` kernel function, `ownProtocol`'s
existing abort. Quality criterion: no new IR arm; one parameterised marked-property predicate; the guard is one bit
read in one place.

## Result

Family (45 files, `.tmp/family.txt` in the lane worktree), base `8fabe1580` → branch: **0 → 9 pass**
(15.2.3.6-4-409, 15.2.3.6-4-585, 15.2.3.7-6-a-19, S15.10.5_A2_T2, S15.10.7.2_A9, S15.10.7.3_A8/A9,
S15.10.7.4_A8/A9). The 25 intl402 files now stop at `%Intl%` / Intl service gaps (Intl lane).

Remaining in the family: String.prototype.replace with a function replacement (5 files); construction through a
value of %RegExp% (`new RegExp.prototype.constructor`, 2 files, built-in values lane); `.exec`/`.test` on a
number receiver (3 compile refusals); eval/generator refusals in annexB and literals (eval lane).

Guards (branch `8b2d08e63`, 2026-12-18/19): ES5 guard 1500 files vs `main.jsonl` (`da995e6f`): 0 lost (28 gained,
from main's movement); ES2015 guard 600 files vs `es2015-base600.jsonl`: 0 lost. Byte identity
(`scripts/prepared-byte-identity.mts`, 805 programs, base `8fabe1580` vs branch): 804 identical; the one that differs
is row 73, `function k() { return /a/; } k();`, which holds the RegExp family.

Test: `tests/issue-8150-prepared-regexp-realm.test.ts` (4 cases, node agreement in a fresh realm; all fail on base).
Tests that pinned the old abort-at-write now pin the new behaviour: `issue-7826-prepared-regexp-split-dispatch`
(each write takes effect, then split/replace is the site abort), `issue-7369-prepared-string-split` (same),
`prepared-regexp-match-protocol` (a replaced `exec` is called by `match`, agreeing with node),
`issue-7739-identity-only-named-abort` (the "new key on RegExp.prototype aborts" row is gone).

Re-measured after the review fixes (2026-12-19, `--jobs 1`): family 45 files still **9 pass** (same files); ES5
guard 1500 files vs `main.jsonl`: 0 lost (28 gained); ES2015 guard 600 files vs `es2015-base600.jsonl`: 0 lost (34
gained).

Known wording debt: the site abort after a prototype write keeps the detail "on a RegExp with an own property
besides lastIndex" (changing the string would change every split/replace program's bytes); the test pins the abort,
not the wording.

Legacy RegExp statics (review fix): `RegExp.$1`-`$9`, `input`/`$_`, `lastMatch`/`$&`, `lastParen`/`$+`,
`leftContext`/`` $` ``, `rightContext`/`$'` (legacy RegExp features proposal, which V8 ships) are catalog accessors of
%RegExp% whose getters (and `input`/`$_` setters) are unavailable functions. A named read pins and calls the getter,
which aborts; a computed read of an unpinned one is `js.object.unheld`'s abort; `hasOwnProperty`/descriptor reads by a
spelled key answer as node does. Base refused `RegExp.$1` at compile time; the first fix commit read `undefined`.

Size: proving program row 73 (`function k() { return /a/; } k();`, `scripts/prepared-byte-identity.mts` fixtures,
measured 2026-12-19 with `provingOutcome`): base `8fabe1580` 36,193 bytes; first commit `b791aece8` 36,042 (smaller:
%RegExp% lost its identity-only abort dispatch); this fix 36,873 (+680 over base: the legacy keys' literal texts that
every program holding %RegExp% carries). The other 804 programs are byte-identical to `b791aece8` (and so to base).

## Review

Adversarial review of `b791aece8`, verdict "ready after fixes". Each finding and its resolution:

1. *should-fix: once %RegExp% is whole, `RegExp.$1` / `RegExp.input` read `undefined` where base refused.* Fixed: the
   legacy statics are known-but-unmodelled accessors (see Result); `propertyFunctions`
   (`native-realm-requirements.ts`) pins an accessor's functions by a spelled key like a method's, and
   `pinnedMembers` keeps a named constructor's statics when no prototype is reached. Comment now cites the legacy
   RegExp features proposal. Test case "legacy statics are known but unmodelled".
2. *should-fix duplication: `holdsGuardedObject` copied `holdsMarked`.* Fixed: `holdsMarked` takes
   `"identityOnly" | "fixed" | "guarded"`; the copy is gone.
3. *should-fix: the partial-prototype test existed twice (`enumeratesStoredKeys` vs `partialObjectShapes`).* Fixed:
   both read `partialShape(row)` (`native-builtin-functions.ts`), so `storedOwnKeys` is reserved exactly where some
   shape is not whole.
4. *nit: `__realm_regexp_global` answered "not global" for any non-RegExp.* Fixed: it compares the argument with the
   guard's %RegExp.prototype% (`ref.eq`) and keeps the cast, so a wrong caller traps.
5. *nit: default `mark = "fixed"`.* Fixed: both callers pass the mark.
6. *nit: the test pinned the misleading abort wording.* Fixed: it pins the abort without the detail (wording kept:
   changing it changes every split/replace program's bytes).

