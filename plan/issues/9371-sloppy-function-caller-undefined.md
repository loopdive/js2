---
id: 9371
title: "IR: pin a sloppy function's own `caller` (`undefined`) and fold the duplicated realm-undefined pair"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: functions
es_edition: es5
goal: ir-full-coverage
related: [7489, 7354, 9217]
assignee: "ttraenkler/function-caller"
origin: "ES5 IR lane wave 5 (lead, 2026-12-25): family function-caller"
---

# IR: pin a sloppy function's own `caller`, fold the realm-`undefined` copies

## Superseded core change

This lane set out to make a sloppy function's own `caller` read `undefined` instead of `null`, so that
`language/arguments-object/10.6-13-a-2.js` and `10.6-13-a-3.js` (which call `arguments.callee.caller` unless it is
`undefined`) pass on the Prepared path. #9217 (`dd764a041`) landed the same value change on main first, with the
same mechanism (`builtinUndefined(kernel)` in `buildSourceFunctionInitDefinition`). On merging main this branch took
main's version of `source-function-object-bodies.ts` and dropped its own `caller: { key, value }` operand; no
behaviour change remains in this PR.

What remains:

- **Dedupe.** The realm-`undefined` instruction pair (`global.get undefined; value.from_object`) had copies beside the
  exported `builtinUndefined` (`builtin-function-bodies.ts`): two inline in `native-source-objects.ts`, one inline in
  `buildBuiltinFunctionArgument`, and a private `undefinedValue` in `ordinary-object-descriptor-definitions.ts`. All
  now call `builtinUndefined`. Same instructions, so no byte changes.
- **Tests.** `tests/issue-9371-sloppy-function-caller.test.ts`: node-agreement probes (the caller callback of the
  two ES5 tests, the own property's shape, Function.prototype's accessors, the strict-caller TypeError) and a pinned
  block for every read the reviewer probed. `tests/issue-7489-function-caller.test.ts`: its local `pinned` helper is
  `agreesWithNode` with a fixed expectation instead of a second copy of that helper's body.

## Implementation Plan

- `src/backend/wasmgc/resources/native-source-objects.ts`, `src/runtime/wasmgc/values/builtin-function-bodies.ts`,
  `src/runtime/wasmgc/values/ordinary-object-descriptor-definitions.ts`: replace the copies with `builtinUndefined`.
  `ordinary-object-descriptor-definitions.ts` now imports `builtin-function-bodies.ts` (same directory; no file in
  `src/runtime/wasmgc/values/` imports the former, so no cycle).
- Quality acceptance: no new helper, arm or module; net fewer lines in `src/`.

## Result

Measured 2026-12-25 on the merged branch against main ebc163476 (which already carries #9217), Prepared census
(`--harness real --jobs 1`):

- The 271 test262 files that read `.caller` (`.tmp/caller-rel.txt`): 250 → 250 pass, no verdict changes. Both
  `language/arguments-object/10.6-13-a-2.js` and `10.6-13-a-3.js` pass on main and here. The two
  `staging/sm` files that assert `caller === null` (`extensions/censor-strict-caller.js`,
  `Function/function-caller-restrictions.js`) went pass → fail with the `undefined` value (#9217 on main, and this
  branch before the merge); `staging/` is proposal scope, which the runner skips, so neither is a counted verdict.
- ES5 guard (1,474 files, base `s5-base.jsonl`, main aa831868f): 0 lost, 1 gained. ES2015 guard (600 files, base
  `s15-base.jsonl`): 0 lost, 1 gained (`language/statements/variable/dstr/ary-ptrn-rest-obj-id.js`, a base crash).
  Both are main's movement since aa831868f, not this change. The ES2015 guard ran once, whole, after the merge.
- Byte identity (`scripts/prepared-byte-identity.mts`, the 805 programs of
  `tests/fixtures/prepared-proving-programs.json`, 777 of which compile): base main ebc163476 and this branch print
  identical output. That proves the dedupe changes no Prepared bytes for those programs; it says nothing about the
  `caller` value itself, which this branch no longer changes.
- Before the merge, the reviewer's A/B on the branch's own value change (now #9217's) showed: a program with no
  function, with only strict functions, or with a sloppy function whose `caller` is never read compiles to identical
  bytes; a program that reads a sloppy `caller` changes (the init body's value operand). That matches #9217's change.
- `tests/issue-9371-sloppy-function-caller.test.ts` and `tests/issue-7489-function-caller.test.ts`: 37 / 37 pass.

## Review

Adversarial review of ec4ab0c81 (fresh context); every finding fixed:

1. BLOCKER — `tests/issue-7489-function-caller.test.ts` still pinned `null`. Fixed: the pins are `undefined`
   (`undefinedundefinedtruetrue`, `undefinedTE`, `h() !== undefined`), the header and the pin comment say so, and
   the local `pinned` helper is now `agreesWithNode` with a fixed expectation (the helper's `node` parameter) instead
   of a second copy of its body.
2. SHOULD-FIX — the new `undefinedValue` duplicated `builtinUndefined`. Fixed: removed; `native-source-objects.ts`
   calls `builtinUndefined` at its sites, and the private copy in `ordinary-object-descriptor-definitions.ts` and the
   inline copy in `builtin-function-bodies.ts` fold into it (same directory, no new cycle). After merging main the
   `caller` site itself is #9217's `builtinUndefined(kernel)`.
3. SHOULD-FIX — `f.caller === undefined || f.caller === null` passed before and after. Fixed: the line is gone
   from the node-agreement test; a pinned block asserts `undefined` for every read the reviewer probed
   (declaration, expression, named expression, while running, `arguments.callee.caller`, the own descriptor, the own
   key order) and that a bound function, a method and an arrow own no `caller`.
4. NIT — the 152-character comment line is rewrapped to 120.
5. NIT — the byte-identity claim is stated precisely in `## Result`, with the reviewer's A/B.
