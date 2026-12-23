---
id: 8680
title: "Prepared IR path: the reviver walk of JSON.parse is one IR algorithm that answers proxies"
status: ready
assignee: ttraenkler/session-m
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: json
goal: spec-completeness
depends_on: [8360]
related: [7771, 8363, 8676]
---

# #8680 — JSON.parse with a reviver that puts a proxy into the result

## Problem

InternalizeJSONProperty (§25.5.1.1) walks the parsed value and calls the reviver. The reviver may store any object where
the walk goes next, a proxy too. The walk is a Wasm body (`internalize` and `applyRevived` in
`src/runtime/wasmgc/values/json-reviver-bodies.ts`) that treats every value as an ordinary realm object, and proxies are
answered only in the IR's algorithms (`dynamic-proxy.ts`). So the walk skips a proxy's members and none of its traps run.

Measured on main `1d40c418b2`, 2026-12-23: 9 of 11 files of `built-ins/JSON/parse` whose reviver stores a proxy fail:
`revived-proxy`, `revived-proxy-revoked` and the seven `reviver-*-err` files. They are not ES2026 files.
`reviver-array-define-prop-err` stops earlier (`a dynamic value flows into null without a conversion`), and
`revived-proxy` also needs a [[Set]] of a proxy without a `set` trap, so the walk alone is not expected to turn those two.

## Implementation Plan

Follows JSON.stringify (#8363): the recursion is one lifted helper, its body an IR algorithm.

- **New `src/ir/program/dynamic-json-revive.ts`**, next to `dynamic-json-stringify.ts`: InternalizeJSONProperty over
  the dynamic carrier. `jsonParse` moves there from `builtin-method-algorithms.ts`, because it then writes the root step.
- **New row `JSON_REVIVE_HELPER`** in `SHARED_CONVERSIONS` (`to-primitive-variants.ts`), parameters `holder`, `key`,
  `record`, `reviver`, and its body in the helper table of `dynamic-value-legalization.ts`.
- **Reused, not rewritten:** `getNamed` / `getIndex` for [[Get]], `lengthOfArrayLike`, `ownKeyList` with
  `js.object.own-enumerable-names`, `indexLoop`, `callbackCall` for the reviver, and the steps of Reflect.deleteProperty and
  Reflect.defineProperty for [[Delete]] and CreateDataProperty, whose `false` the walk ignores. Before writing code, check
  that each answers a proxy; one that does not is extended where it lives, not wrapped here.
- **Stays native:** the parser and its parse records (value, children, source), which user code cannot reach.
  `js.object.json-parse` splits into the plain parse and a parse that answers the root record, plus one read of a record's
  field. The record is an opaque carrier in the IR.
- **Deleted:** `internalize`, `applyRevived`, the `walk`, `apply`, `names` and `parse-with-reviver` functions, their
  operands in `ReviverBodies`, and `reviverCall` with its reservation, if nothing else calls it.

Edge cases:

- an array's length is read once, before the first callback; an object's names are a snapshot;
- a revoked proxy is a TypeError from IsArray;
- the `source` property of the context appears only while the value is still the parsed primitive (#7771);
- a reviver that is not callable leaves the plain parse, without a helper call.

Start only when #8360 is on main: it changes `jsonParse`'s neighbours and calls `js.object.json-parse` itself.

## Acceptance criteria

- The seven files not named above as blocked pass; no file of `built-ins/JSON` changes from pass.
- Order and arguments of the traps equal the specification's steps for an array proxy, an object proxy and a revoked one.
- Code quality: one walk in the code base of the Prepared path, no proxy test inside it, no Wasm body left without a caller.
- A program without a reviver compiles to the same bytes (`scripts/prepared-byte-identity.mts`), except where
  `js.object.json-parse` is split, which the PR lists.
