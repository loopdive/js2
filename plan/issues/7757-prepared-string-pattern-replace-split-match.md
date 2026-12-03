---
id: 7757
title: "Prepared path: String.prototype replace / split / match with a string pattern"
status: ready
created: 2026-12-02
updated: 2026-12-02
priority: medium
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7684, 7689, 7693, 7694]
---

# `replace`, `split` and `match` with a string pattern on Prepared standalone

## Problem (measured)

On main `d93a7ae7` (2026-12-02, probe through `src/test262/test262-prepared-entry.ts`, `target: "standalone"`):
`function f(s){ return s.replace("_","") }` and `function f(s){ return s.split(" ") }` end at a run-time abort; with
a typed receiver (`var s = "a_b"`) the program is refused (`js.closure.call:2 … has no Prepared intrinsic`).

acorn 8.16.0 (`tests/dogfood/.acorn/package/dist/acorn.mjs`, `grep` on 2026-12-02) calls `.replace(` 6 times,
`.split(` once and `.match(` once, every time with a RegExp. Those RegExp forms are lane #7689's. No acorn call
passes a string pattern, so this issue is not on the acorn milestone's path; it completes the methods #7689 adds.

## Scope

The string-pattern arms of `String.prototype.replace` (§22.1.3.19, with GetSubstitution for a string replacement and
a call for a function replacement), `split` (§22.1.3.23, with `limit`) and `match` (§22.1.3.13: a string pattern is
compiled as a RegExp, so it depends on #7689).

## Implementation Plan

To be written before code, on the structure #7693 leaves:

- Each method is one row of the String method table (`NATIVE_STRING_PROTOTYPE_ALGORITHMS` in
  `src/runtime/contracts/native-realm-catalog.ts`, built in `src/ir/program/string-method-algorithms.ts`). Lane
  #7689 adds the rows with their RegExp-argument arm; this issue adds the arm for every other argument kind
  (ToString of the pattern).
- `replace` with a string pattern reduces to `js.object.string-index-of`, `js.object.string-substring` and
  `string.concat`, which #7693 provides; only GetSubstitution needs new code.
- `split` answers an array: it uses lane #7694's realm arrays.
- Measure first: a yield number comes from a run on current main, with its date and head.

## Acceptance

`agreesWithNode` per method on dynamic and typed receivers: no match, first match only for `replace`, `$$` / `$&` /
`` $` `` / `$'` substitutions, a function replacement, `split` with an empty separator, an absent separator and a
`limit`, and a `null` / `undefined` receiver's TypeError. Code-quality criterion: no per-method receiver check,
ToString or boxing outside the table.
