---
id: 7727
title: "Prepared path: Object.freeze, seal, preventExtensions, isFrozen, isSealed and isExtensible on the native realm"
status: done
completed: 2026-12-08
sprint: current
created: 2026-12-03
updated: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
depends_on: [7580, 7739]
related: [7354, 7580, 7710, 7739]
# 2026-12-03: id allocated by claim-issue for ttraenkler/codex (origin/issue-assignments 7727.json); the work landed
# as PR #7727 (fork) and was recreated as PR #7990. Issue file written 2026-12-08 from the adversarial review.
---

# #7727 — Object integrity on the Prepared path

## Problem

On main, `Object.freeze`, `Object.seal`, `Object.preventExtensions`, `Object.isFrozen`, `Object.isSealed` and
`Object.isExtensible` are not native `Object` statics (`NATIVE_OBJECT_STATICS`), so the Prepared path refuses every
program that calls one (`Object.freeze is not reachable on this path yet`). Measured 2026-12-08 on main @ 439496ce4f1
with the CI chunk runner (IR path, standalone, honest oracle): all 317 files under
`built-ins/Object/{freeze,seal,isFrozen,isSealed,preventExtensions,isExtensible}` fail, 200 of them ES5.

## Implementation Plan

Where the code goes, and what it reuses:

- **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): the six names join `NATIVE_OBJECT_STATICS`, which
  also makes them held function values (#7580).
- **Contracts** (`manifest.ts`, `ordinary-object-callables.ts`): `js.object.is-extensible` and
  `js.object.prevent-extensions` bind the kernel's existing functions; `js.object.set-integrity` and
  `js.object.test-integrity` take the level as a selector (1 frozen, 0 sealed).
- **Bodies** (`object-static-bodies.ts`): SetIntegrityLevel and TestIntegrityLevel over the shared own-key walk
  (`eachOwnKey`), no second walk.
- **Completeness**: a walk that needs every own key (Symbols too) refuses a partially held row through the named aborts
  of #7739. One function, `partialOwnKeyRows(requests, { allKeys })`, computes both the own-name and the own-key lists;
  one receiver list (`nativePartialOwnKeyReceivers`) and one guard (`abortAtPartialReceivers`) serve
  `getOwnPropertyNames` and the integrity bodies, replacing the copy in `native-realm-arrays.ts`.
- **OrdinarySet** (`source-object-bodies.ts`): creating a property on a non-extensible receiver answers false. The check
  is emitted only when the program can make an object non-extensible (`nonExtensibleObjects`, set from the
  `prevent-extensions` / `set-integrity` uses in `native-realm.ts`), so other programs compile byte-identical to main.
- **IR** (`dynamic-object-statics.ts`): one arm for `freeze`/`seal`/`preventExtensions` and one for the three
  predicates. A primitive argument is returned unchanged (ES2015+). The kernel's PreventExtensions of an ordinary
  object always succeeds, so there is no failure branch.

Acceptance:

- Correctness: the integrity rows of `tests/issue-7580-object-statics.test.ts` agree with node; the named-abort rows
  of `tests/issue-7739-identity-only-named-abort.test.ts` end at the right row; no pass → non-pass on the 317-file
  sample; ES5 passes rise.
- Code quality: no duplicate own-key walk, receiver list or partial-row computation; sibling arms share one shape; no
  branch for a failure the kernel cannot produce.
- Byte identity: a program without an integrity operation compiles to the same bytes as on main
  (`tests/issue-7727-ordinary-set-extensibility.test.ts` guards the one shared body that changed).

## Result

Measured 2026-12-08, CI chunk runner (`tests/test262-chunk-dynamic.test.ts`, IR path, standalone, honest oracle) over
the same 317 files. Base main @ 140027bd42e; head = PR #7990 after the review fixes.

| | main | head |
|---|---|---|
| ES5 (es5id), 200 files | 0 pass | 181 pass |
| later editions, 117 files | 0 pass | 62 pass |

No pass → non-pass. Byte identity: three programs without an integrity operation (an object write, a constructor with
`Object.keys`, `Object.create`/`defineProperty`/`getOwnPropertyNames` with an array write) compile to the same bytes
(sha256) on main and head. Tests: `tests/issue-7580-object-statics.test.ts` (Prepared Object integrity),
`tests/issue-7739-identity-only-named-abort.test.ts`, `tests/issue-7727-ordinary-set-extensibility.test.ts`.
