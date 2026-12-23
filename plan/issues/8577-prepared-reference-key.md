---
id: 8577
title: "Prepared: a member reference converts its computed key once, and a nullish base throws a TypeError"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir, codegen
language_feature: compound-assignment
goal: ir-full-coverage
es_edition: ES5
depends_on: [8468]
related: [7579, 7690, 7934, 8468]
---

# #8577 — The computed key of a member reference

## Problem

Two causes keep 36 test262 files from passing on main `fa8a250c62` (census of 2026-12-22): `S11.13.2_A7.*_T1`, `_T2` and `_T4` of
`language/expressions/compound-assignment` and the three `lgcl-*-assignment-operator-lhs-before-rhs.js`.

1. `o[k] += v` and `o[k]++` with an object `k` call its `toString` twice, for the read and for the write (11 files). §6.2.5.5 GetValue, step 3.c.i
   stores "? ToPropertyKey(V.[[ReferencedName]])" in the reference, so the PutValue converts nothing. node 25 converts twice; test262 asks for once.
2. `null[k]` with an object `k` ends at the run-time abort, since V8's message renders the key in a way the realm lacks (22 files and the three
   above). §6.2.5.5, step 3.a: ToObject of the base throws a TypeError, before the key is converted. The specification gives no text.

## Implementation Plan

1. `REFERENCE_KEY_HELPER(base, key)` (`dynamic-realm-calls.ts`), beside `PROPERTY_KEY_HELPER`: the front end emits it in `lowerDynamicMemberCompound`,
   which every compound, update and logical assignment of a dynamic member passes. `dynamicMember` says whether the key may need it
   (`keyMayRunCode`): not a name, a concrete primitive or `Symbol.<well-known>`, whose accesses read the key's own definition.
2. `dynamicReferenceKey` (`dynamic-object-statics.ts`), beside `dynamicEvaluatedKey`, whose conversion it uses: an object key throws for a nullish
   base, else becomes its string; any other key stays as it is, so a dynamic number keeps its path. The result is known to hold no object, which spares the read and the write their
   conversion.
3. `computedAccess` (`dynamic-member-access.ts`): a nullish base with an object key throws `unnamedAccessError` in place of the abort.

**Code quality.** One place for the reference's key, no new branch per operator; `symbolMemberReceiver` serves the iterator key and the well-known one;
the module-level `nullish` replaces the local one.

## Acceptance criteria

- An object, function or proxied access converts its key once; keys of any other kind answer as before.
- The TypeError is catchable, runs no key conversion, and comes before the right side of a compound and after that of `=`.
- A program without an access by a key of unknown kind keeps its bytes; no passing test262 file is lost.

## Result

Census of 2026-12-22 (`prepared-census.mts --harness real`):

| Files | Before | After |
| --- | --- | --- |
| the 36 files, on main `fa8a250c62` with #8468 before, on this branch after | 0 pass | 36 pass |
| 9 more files at the same abort: the update operators' `*_A6_T1`, `_T2` and `computed-reference-null-or-undefined.js`, 2026-12-23, PR 8537 `be4d3758ad` against its merge with this | 0 pass | 9 pass |
| 330 files over member writes, `Reflect`, `Proxy` and `Object.prototype` | 232 pass, 98 negative tests skipped | the same, 0 lost |
| 110 more passing files | 110 pass | 110 pass |

Of the 707 control programs 621 keep their bytes and 86 grow by 263 to 728 bytes: a read by a key of unknown kind now holds the message and the
TypeError where it held the abort. 64 of the 86 include `propertyHelper.js`, which has such reads.

**Difference to node.** For an object or function key and a nullish base the message ends before the key: "Cannot read properties of null", where node
adds its rendering of the key (`(reading '#<Object>')`) for some.
