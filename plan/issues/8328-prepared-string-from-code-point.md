---
id: 8328
title: "Prepared path: String.fromCodePoint through the realm"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-21
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: String.fromCodePoint
goal: spec-completeness
assignee: "ttraenkler/claude-es2018-regexp"
---

# #8328 -- Prepared path: String.fromCodePoint through the realm

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, target standalone) the realm's `String`
constructor is modelled as an identity that owns `fromCharCode` only. A read of `String.fromCodePoint` is refused
(`String.fromCodePoint is not reachable on this path yet (#7350 B3bc)`), and the function that contains it becomes
a run-time abort.

The test262 harness helper `buildString` (`harness/regExpUtils.js`) calls
`String.fromCodePoint.apply(null, codePoints)`. Every generated Unicode property escape test builds its subject
strings with it.

## Measurement

Official IR run on main 16b7a835 (2026-12-21), ES2018 RegExp cluster of 464 non-passing files: 441 files
(`built-ins/RegExp/property-escapes/generated/*`) stop at
`aborted in unlowerable unit buildString: dynamic operation String.fromCodePoint is not reachable on this path`.

The error says where the files stop, not how many pass once it is gone: the yield is measured after the change
(see Result).

## Implementation Plan

`String.fromCharCode` is already a realm method called by identity with its whole argument vector
(`src/ir/program/dynamic-builtin-call.ts`). `fromCodePoint` (§22.1.2.2) is the same shape with two differences:
each argument is validated (a RangeError unless it is an integral Number in `[0, 0x10FFFF]`), and a code point
above `0xFFFF` writes two code units.

Target structure:

- **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): one list of String's native statics
  (`fromCharCode`, `fromCodePoint`) replaces the single `STRING_FROM_CHAR_CODE` name where the catalog lists
  String's native members, its identity keys and its value intrinsics.
- **Program facts** (`src/ir/objects/source-plain-objects.ts`) and **operand admission**
  (`src/ir/realm/realm-static-call.ts`): the existing `fromCharCode` tests read that list.
- **Algorithm** (`src/ir/program/dynamic-builtin-call.ts`, moved to a module of its own if the file would grow
  past one concern): one builder over the argument vector, parameterised by the static. `fromCodePoint` is
  written in IR only: a buffer of `2 × count` units (`js.object.string-buffer`), each unit stored with the
  existing `js.object.string-buffer-put`, the write position in a slot, and the result cut to the units written
  with the existing `js.object.string-substring`. The RangeError is `rangeErrorAnswer`
  (`dynamic-realm-calls.ts`), as `String.prototype.repeat` raises its own.

Reused: the argument loop (`forEachArgument`), the string buffer contracts, the substring contract, the
RangeError builder. No new runtime contract, no backend body, no host import. Nothing is duplicated: the
`fromCharCode` rung and the `fromCodePoint` rung share the identity test and the vector loop.

Acceptance criteria:

- `String.fromCodePoint` direct, saved (`var f = String.fromCodePoint`) and through `.apply` agrees with node,
  including astral code points, `-0`, the RangeError cases (`-1`, `1.5`, `0x110000`, `NaN`, `Infinity`) and
  argument conversion order.
- No file of `es2018-passing.txt` or of the ES5/ES2015 String and RegExp sample loses its pass.
- Code quality: no new runtime contract; the two statics are one parameterised path with no copied loop; no
  function above the function budget and no budget grant.

## Result

Measured 2026-12-21 with `scripts/run-test262-vitest.sh` (`TEST262_COMPILER_PATH=ir`, target standalone) on one
list of 1,446 files: the 464-file ES2018 RegExp cluster, 960 files that passed in the official run (every second
file of the ES2018 passing list, every third passing `built-ins/String` file, every fourth passing
`built-ins/RegExp` file, and the passing `fromCharCode` / `Function.prototype.apply` files) and 22 further files
whose recorded error named `String.fromCodePoint`.

| | base (main f7a235c5be) | this change (04fe83e970) |
| --- | --- | --- |
| pass, all 1,446 | 960 | 1,423 |
| pass, cluster of 464 | 0 | 441 |
| pass, 22 files outside the cluster | 0 | 22 |
| lost passes | | 0 |

All 441 generated property escape files pass. The 23 cluster files that still fail are other mechanisms:
`RegExp.prototype[Symbol.replace]` is not a realm method (8), the run-time pattern compiler refuses escaped or
non-ASCII group names (4), a `let` captured by a closure in a top-level loop (3), a dynamic value into `any` (2),
`class extends RegExp` (2, #8167), `RegExp.prototype.compile` and `$262.createRealm` (2), a BigInt literal (1) and
`\b` inside a lookbehind (1, #8345).

Not caused by this change: six `aborts …` cases of `tests/issue-7350-b3a-realm-wrapper-constructors.test.ts` failed
the same way on main f7a235c5be (measured with the changed sources swapped out). They pinned run-time aborts that
main no longer has. Since this change edits that file, the pins are replaced by one agreement case for the
programs that now answer as node does and one abort case that still holds; the two programs that fail emission are
filed as #8357.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 8731 (`6e143a4f4e`, `tests/issue-8328.test.ts`).
