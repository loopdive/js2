---
id: 7692
title: "Prepared path: a run-time string key the receiver's chain lacks is an ordinary absent key"
status: in-progress
sprint: current
created: 2026-12-02
updated: 2026-12-02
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

## Implementation Plan

Target structure (code quality is an acceptance criterion, see below):

1. **Pure data, backend independent** — `src/ir/program/native-realm-requirements.ts`, next to `heldCatalogRows`
   (which it reuses): `unheldMemberKeys(description)` → for each held row that is not `identityOnly`, the string keys
   the catalog row has and the held row lacks, each marked with whether it blocks a write (accessor or non-writable
   data). Rows with no such key are omitted. No second walk of the catalog elsewhere.
2. **One new realm contract** `js.object.unheld(receiver, key, write: i32) → boolean`, declared next to its siblings
   (`src/ir/runtime/ordinary-object-callables.ts`, `src/ir/runtime/contracts/manifest.ts`), bound in
   `src/backend/wasmgc/resources/native-source-objects.ts` in the same shape as `js.object.has` / `js.object.has-own`,
   body in `src/runtime/wasmgc/values/` beside the bodies it resembles. The body walks the receiver's chain with the
   kernel's own `getPrototypeOf` and, for each held object with unheld keys, compares identity against the object's
   singleton and then the key against its unheld keys (`sameValue`), the per-singleton key-list shape
   `provenOwnMisses` already uses (`builtin-function-property-bodies.ts`). If that shape can be shared with
   `provenOwnMisses` (one "singleton → key literals" operand type and one emitter of "is this (object, key) pair
   listed"), share it instead of writing a second one. With `write` set only the write-blocking keys count. The
   contract, its literals and its function exist only in a realm whose program uses it (as for every other contract).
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
