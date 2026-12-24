---
id: 7692
title: "Prepared path: a run-time string key the receiver's chain lacks is an ordinary absent key"
status: done
completed: 2026-12-03
sprint: current
created: 2026-12-02
updated: 2026-12-03
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7684, 7579, 7561, 7486, 7609]
---

# #7692 — Prepared path: a run-time string key the receiver's chain lacks is an ordinary absent key

## Problem

On the Prepared whole-program path (standalone WasmGC) a member access with a computed string key aborts at run
time whenever the receiver's prototype chain does not hold the key and the key is not a canonical numeric string
(`computedAccess` → `canonicalNumeric`, `src/ir/program/dynamic-member-access.ts`). The abort reason is "a computed
string key the receiver's chain lacks: it may name a built-in member the realm did not hold".

The reason is real but far too wide. A realm holds a built-in object member by member (#7561: only the members a
constant key of the program spells), so a missing key _may_ be a built-in member the realm left out. #7579 answered
that by aborting on every such miss. So a dictionary cannot be filled or probed:

Measured 2026-12-02 on main `d93a7ae7` (`.tmp` probe through `src/test262/test262-prepared-entry.ts`, same options as
`tests/helpers/prepared-node-agreement.ts`):

| program                                                                        | compile | run                |
| ------------------------------------------------------------------------------ | ------- | ------------------ |
| `var d = {}; function put(k, v) { d[k] = v; } put("a", 1); var out = d.a;`     | ok      | trap (unreachable) |
| `var d = {a:1}; function get(k) { return d[k]; } var out = get("b");`          | ok      | trap (unreachable) |
| `var d = {a:1}; function get(k) { return d[k]; } var out = get("a");`          | ok      | returns            |
| `var d = {}; function put(k, v) { d[k] = v; } put("1", 1); var out = d[1];`    | ok      | returns            |

acorn (umbrella #7684, milestone M1) dies here first, in `kw` at `keywords[name] = new TokenType(name, options)`
(found by session A1 executing acorn); it has 21 computed-key writes plus computed reads (`keywords$1[...]`,
`types$1[...]`) whose key is any identifier of the parsed source.

## Design

The question "may this key name a member the realm did not hold?" has an exact answer at run time, and only the realm
knows it: a key names such a member exactly when some object **on the receiver's chain** is a built-in the realm
holds and the catalog gives that object an own string-keyed property under this key which the realm left out. For an
ordinary `{}` whose chain is Object.prototype the candidates are Object.prototype's twelve keys minus those held; a
key such as `"map"` is not among them even where the realm holds a partial Array.prototype, because Array.prototype is
not on that chain. (A check against one program-wide name set would abort `keywords["with"]` and every identifier
named like an array method, so it must be per chain.)

Facts this relies on (checked 2026-12-02 on `d93a7ae7` with a `.tmp` script comparing `NATIVE_REALM_CATALOG` rows
against node's `Object.getOwnPropertyNames`):

- every catalog row that is **not** `identityOnly` lists all string keys the specification gives the object
  (Object.prototype 12/12, Function.prototype 9/9, Array.prototype 40/40, String.prototype 52/52, Number.prototype
  7/7, Boolean.prototype 3/3, Error.prototype 4/4, TypeError.prototype 3/3);
- an `identityOnly` row (constructors, `Math`, `Date.prototype`, the global object) already aborts in the kernel on an
  own miss (`BUILTIN_IDENTITY_ONLY_FLAG`, `abortUnknownOwnMiss`), so a chain through one never reaches the new arm.

So the set a realm did not hold of a row is pure data: the catalog row's string keys minus the keys of the same row in
`heldCatalogRows(description)`.

For a **write**, OrdinarySet creates an own data property on the receiver when the inherited property is a writable
data property (§10.1.9.2 step 2), which is what `constantWrite` already relies on ("Every key Object.prototype holds
but its accessor is a writable data property"). So a write is blocked only by an unheld **accessor** or
**non-writable data** member (`__proto__` on Object.prototype); `d["toString"] = v` on `{}` creates an own property
whether or not the realm holds `Object.prototype.toString`.

For a **delete**, OrdinaryDelete reads only the receiver's own property (§10.1.10.1): `delete o["toString"]` on `{}`
answers `true` whether or not the realm holds `Object.prototype.toString`, so only a member the realm left out of the
receiver itself counts (`delete Array.prototype[k]` with `k = "map"`).

V8's own error keys (`stack`, `captureStackTrace`, `stackTraceLimit`, `prepareStackTrace`, `V8_ERROR_KEYS`) are no
catalog member, yet node answers them. A constant key refuses them where a value may be an error (`b.errors`); the
computed path must not answer them as absent either, so where the realm holds the Error family they count as left
out on any receiver (since #8960 on an error or an object made from one), for every access (a write would make an enumerable own property where V8 keeps a
non-enumerable one; a delete is aborted too, the safe answer).

## Implementation Plan

Target structure (code quality is an acceptance criterion, see below):

1. **Pure data, backend independent** — `src/ir/program/native-realm-requirements.ts`, next to `heldCatalogRows`
   (whose held-value test, `heldValueIds`, it reuses): `unheldKeysOf(description)` → for each held object that is not
   `identityOnly`, the string keys of its catalog row the kernel does not seed, the write-blocking ones (accessor or
   non-writable data) first, plus V8's error keys where the Error family is held. Rows with no such key are omitted.
   No second walk of the catalog elsewhere.
2. **One new realm contract** `js.object.unheld(receiver, key, selector: i32) → boolean` (selector: the access,
   `UNHELD_ACCESS = { read, write, delete }` next to `WRAPPER_DATA` in the catalog module), declared next to its siblings
   (`src/ir/runtime/ordinary-object-callables.ts`, `src/ir/runtime/contracts/manifest.ts`), bound in
   `src/backend/wasmgc/resources/native-source-objects.ts` in the same shape as `js.object.has` / `js.object.has-own`,
   body in `src/runtime/wasmgc/values/` beside the bodies it resembles. The body walks the receiver's chain with the
   kernel's own `getPrototypeOf` and, for each held object with unheld keys, compares identity against the object's
   singleton and then the key against its unheld keys (`sameValue`), the per-singleton key-list shape
   `provenOwnMisses` already uses (`builtin-function-property-bodies.ts`). If that shape can be shared with
   `provenOwnMisses` (one "singleton → key literals" operand type and one emitter of "is this (object, key) pair
   listed"), share it instead of writing a second one. Every key counts at the receiver; past it a read counts every
   key, a write only the write-blocking ones, a delete none. The contract, its literals, its function and its key data
   exist only in a realm whose program uses it (as for every other contract).
3. **IR** — `src/ir/program/dynamic-member-access.ts`, `computedAccess`: on a chain miss, ask `js.object.unheld`;
   where it answers true keep the existing run-time abort (same reason text, `UNPINNED_KEY`), else the absent arm (a
   read answers `undefined`, a write is `putValue`, a delete is `ordinaryMemberDelete`). `canonicalNumeric` is
   **removed** (a canonical numeric string is never a built-in member's name, so the general rule covers it): the
   change replaces a special case by the general rule, it does not add an arm beside it. Update the module comment of
   `computedAccess` and `COMPUTED_KEY_CONTRACTS`' comment in `native-realm-requirements.ts` to the new rule.
4. No change to select, to what a realm holds, to the ordinary pipeline or to the gc/JS-host lane.

Not in scope (filed or left as is): a primitive receiver with a computed key (still the run-time abort), String
objects' index keys, symbol keys, holding more built-in members.

### Code-quality acceptance criterion

- `computedAccess` gets shorter or stays the same size; `canonicalNumeric` and its number→string round trip are
  gone, and no numeric special case remains for the chain-miss decision.
- The unheld set is derived in exactly one place from `heldCatalogRows`; the backend only turns it into literals and
  singleton indices; the kernel body holds no catalog knowledge.
- The new contract is declared, bound and implemented in the same files and the same shape as `js.object.has` /
  `js.object.has-own`; no new file unless an existing one would exceed its budget (then split by concern and add the
  file to `scripts/compiler-boundaries.json`).
- No per-site growth beyond one call and one branch.

## Acceptance

- `agreesWithNode` (tests/helpers/prepared-node-agreement.ts), new `tests/issue-7692-computed-key-absent.test.ts`:
  - write then read with run-time keys on `{}`, overwrite, read of a missing key (`undefined`), `in`/`hasOwnProperty`
    after the write, delete of a missing key;
  - keys colliding with Object.prototype names: write `"toString"`, `"hasOwnProperty"`, `"constructor"`,
    `"valueOf"` then read back; reads of those keys either agree with node (member held) or abort at run time with
    the unchanged reason (member not held), never a wrong `undefined`;
  - `"__proto__"`: agrees with node or aborts at run time, never creates an own data property;
  - numeric-string keys (`"1"`, `"01"`, `"1.5"`, `"-0"`) on objects and arrays;
  - a function receiver and an array receiver with an absent ordinary key (`"zzz"`) and with a key naming an unheld
    built-in member (must abort, e.g. an Array.prototype method the program does not spell);
  - an acorn-shaped dictionary: `keywords[name] = …` over a word list including `"with"`, `"catch"`, `"map"`,
    `"constructor"`, then lookups of present and absent words.
- Existing tests that pin the old abort (`tests/issue-7471-prepared-delete.test.ts`,
  `tests/issue-7579-array-literals.test.ts`, others found by grep) are updated only where the abort correctly moves,
  each change named in the PR.
- The four probe programs above all return.
- Gates: loc/func budgets, coercion sites, oracle ratchet, dead exports, compiler boundaries, typecheck.
  `npm run -s check:prepared-bytes`: a difference is expected only for corpus programs with a computed string-key
  access (the per-site numeric round trip is replaced by one realm call); every other program byte-identical.
  Ordinary pipeline and gc bytes unchanged (`scripts/byte-diff-corpus.mts --corpus sample`).

## Result

**Correction after release review (2026-12-03, PR #7744 dequeued):** the first version asked `js.object.has` first and
`js.object.unheld` only on a chain miss. So a property further along the chain stood in for a left-out member nearer
the receiver: `put(Object.prototype, "map")` through a run-time key, then `read([], "map")`, answered `77` where node
answers Array.prototype's `map`. The walk is now positional and is asked first: at each chain step an own property of
the key ends it with "answered exactly" (the kernel's `findOwn`), a listed left-out key ends it with the abort. Tests:
the wrong-answer program (now the abort) and its sound sibling (a key no built-in on the chain names, inherited
through an array, an object and a function).


What was built (branch head after the review fixes; base `origin/main` `1eb1cc19`):

- **Key data**, `src/ir/program/native-realm-requirements.ts`: `unheldKeysOf(description)` → `UnheldKeys` (the shared
  type, `src/runtime/contracts/native-realm-catalog.ts`, generic over how a key and an object are named), or
  `undefined` where the program never calls `js.object.unheld` (the one gate the literal plan and the kernel share).
  Per held, non-identity-only object: its catalog row's string keys the kernel does not seed, the write-blocking ones
  (accessor, read-only data) first with their count `blocking`; plus `error` (#8960; first `anyReceiver`), V8's error keys where the realm
  holds the Error family.
- **One "the realm holds this value" answer**: `heldValueIds(description)` and the predicate `refersWithin(ids,
  property)`, used by `heldCatalogRows`, `unheldKeysOf`, the kernel's seeding (`realmEntryOf`,
  `src/backend/wasmgc/program/native-realm-families.ts`, which replaces the closure in `native-realm.ts`) and the
  literal plan (`planNativeRealmLiterals`, whose local predicate is gone). The literal plan passes the held _row_ ids,
  not the held values: a row every realm holds keeps the keys of its methods the realm holds no value of, which keeps
  the literal table, and so every program's bytes, unchanged. What the kernel seeds and what `unheldKeysOf` lists are
  tied by an invariant test (three realms: disjoint, and together the catalog row's string keys).
- **Contract** `js.object.unheld(receiver, key, selector) → i32`, selector `UNHELD_ACCESS` (`{ read, write, delete }`,
  catalog module, re-exported by `builtin-prototype-keys.ts` beside `WRAPPER_DATA`): declared in
  `src/ir/runtime/ordinary-object-callables.ts` / `manifest.ts`, bound in
  `src/backend/wasmgc/resources/native-source-objects.ts` (an optional dependency `unheld?`, like `wrappers?`/`date?`),
  body `buildSourceObjectUnheldDefinition` in `src/runtime/wasmgc/values/source-object-bodies.ts`.
- **Body**: V8's keys are tested once, before the walk; then one identity test per held object per chain step, inside
  it the blocking keys, then the other keys under one guard (`allKeys`: set at the receiver, and past it only for a
  read). A delete answers after the receiver. The (object, key) test is two shared emitters, `ifSameValue` and
  `testEachKey` (`builtin-function-property-bodies.ts`), which `abortUnknownOwnMiss` also uses with unchanged bytes.
- **IR**: `computedAccess` (`src/ir/program/dynamic-member-access.ts`) calls the contract on a chain miss with the
  access's mode (`UNHELD_ACCESS[mode]`); `canonicalNumeric` and the `toNumber` builder are removed.

Selector modes: **read** — a left-out key anywhere on the chain; **write** — any left-out key of the receiver, past it
only one that stops OrdinarySet creating the receiver's own property (§10.1.9.2); **delete** — only a left-out key of
the receiver itself (OrdinaryDelete, §10.1.10.1).

V8-key rule: `V8_ERROR_KEYS` moved from `dynamic-member-access.ts` to `builtin-prototype-keys.ts` (one list). Where the
realm holds `%Error%` (the condition behind the legalization's `errors`), a computed read, write or delete of one of
them aborts on any receiver (since #8960 an error or an object made from one), as a constant key refuses it. Before the fix `typeof get(new Error("m"), "stack")` and
`get(Error, "captureStackTrace")` answered `undefined` (a wrong answer).

Pre-existing test expectations changed:

| test                                                               | change                                                                                                                                       | reason                                                                                                                                                                             |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/issue-7579-array-literals.test.ts` "a computed read of an absent name", "a computed write of a new name" | abort rows → one agrees row | #7692 itself: an absent name is absent |
| `tests/issue-7579-array-literals.test.ts` "for-in over a literal in a function" | abort row → agrees row | already returned node's answer on main `d93a7ae7` (the for-in snapshot, #7377), unrelated to #7692 |
| `tests/issue-7471-prepared-delete.test.ts` "an unpinned computed string key" | `delete o[k]` with `k = "a"` → `delete Array.prototype[k]` with `k = "map"`, still the abort with the same reason; node runs the rows in a fresh realm | a key the receiver lacks now answers `true`; the row keeps a real abort through a member the realm left out of the receiver itself |

Deviations from the plan: the key data is per object with a write-blocking prefix rather than per key with a flag;
the set is the catalog keys the kernel does not seed (an accessor counts unless seeded), not "catalog row minus
`heldCatalogRows` row" (`heldCatalogRows` keeps every property of a row every realm holds); V8's error keys and the
delete mode were added after review.

Left out (unchanged, still the run-time abort or a refusal): `k in o` with a run-time key (aborts at its own site; a
test row pins it), a primitive receiver, String objects' index keys, arguments objects, symbol keys.
