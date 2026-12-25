---
id: 9371
title: "IR: a sloppy function's own `caller` reads `undefined`, so a test that calls its caller back passes"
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
related: [7489, 7354]
assignee: "ttraenkler/function-caller"
origin: "ES5 IR lane wave 5 (lead, 2026-12-25): family function-caller"
---

# IR: a sloppy function's own `caller` reads `undefined`

## Problem

On the Prepared path (`TEST262_COMPILER_PATH=ir`) `language/arguments-object/10.6-13-a-2.js` and `10.6-13-a-3.js`
fail with an uncaught exception. Both run

```js
function test2() {
  if (arguments.callee.caller === undefined) called = true; // extension not supported
  else arguments.callee.caller(true);
}
```

from a sloppy `test1`. #7489 gave every sloppy plain function V8's own read-only `caller` with the value `null`
always; `null !== undefined`, so the test calls `null(true)` and throws a TypeError.

## What JavaScript answers

- A strict, arrow, method, generator, async or built-in function has no own `caller` (§17.1 forbidden extensions);
  the read reaches %Function.prototype%'s accessor, whose getter is %ThrowTypeError% (§10.2.4
  AddRestrictedFunctionProperties). Unchanged here.
- A sloppy plain function's `caller` is an implementation extension. §17.1 constrains only its value: never a strict
  function. V8 answers the active sloppy caller, else `null`.
- The two tests accept `undefined` or the calling function. `null`, the value #7489 chose, is neither.

## Implementation Plan

Measured on main f57984a02 (2026-12-25): of the 271 test262 files that read `.caller`, 113 are in the ES5 census;
111 pass, the two above fail. Every `caller` test that passes on main is satisfied by `undefined` too:
`x.caller || x.caller.throwTypeError` throws a TypeError for `undefined` as for `null`, and the
forbidden-extension tests only require the value not to be a strict function.

Options considered:

| semantics | 10.6-13-a-* | cost |
|---|---|---|
| no own `caller` (read reaches %ThrowTypeError%) | fail (TypeError) | and loses V8's own-property shape |
| own `caller` = active sloppy caller (V8) | pass | a live caller cell written on every sloppy call: bytes of every program change |
| own `caller` = `undefined` | pass | one constant |

Chosen: the own property keeps #7489's shape and position (non-writable, non-enumerable, non-configurable, after
`name`); its value is the realm's `undefined`.

- `src/runtime/wasmgc/values/source-function-object-bodies.ts` `buildSourceFunctionInitDefinition`: the
  `callerKey` operand becomes `caller: { key, value }`, so the body no longer hard-codes the value.
- `src/backend/wasmgc/resources/native-source-objects.ts` `sourceFunctionInit` passes the realm's `undefined`
  global through the existing `builtinUndefined` (`builtin-function-bodies.ts`), which now also replaces the copies
  of the same instruction pair elsewhere in that file, in `builtin-function-bodies.ts` itself and the private
  `undefinedValue` of `ordinary-object-descriptor-definitions.ts`.
- Only Prepared programs that create a sloppy function object reach this body; the JS-host lane and the ordinary
  pipeline are untouched.

Quality acceptance: no new arm or module; the value is an operand of the existing init body, next to its key.

## Result

Measured 2026-12-25, base main f57984a02 vs this branch, Prepared census (`--harness real`):

- All 271 test262 files that read `.caller`: 250 → 250 pass. Gained `language/arguments-object/10.6-13-a-2.js` and
  `10.6-13-a-3.js` (ES5). Lost `staging/sm/extensions/censor-strict-caller.js` and
  `staging/sm/Function/function-caller-restrictions.js`: both assert `caller === null` (SpiderMonkey's legacy-reflection
  proposal). `classifyTestScope` puts `staging/` in proposal scope, which the runner skips, so neither is a counted
  verdict. Passing all four needs the live caller (option 2 above), left out on purpose.
- ES5 guard (1,474 files): 0 lost, 1 gained. ES2015 guard (600 files): 0 lost.
- `scripts/prepared-byte-identity.mts`: all 805 proving programs byte-identical.
- `tests/issue-9371-sloppy-function-caller.test.ts`: node-agreement probes for the caller callback and for the
  property's shape, Function.prototype's accessors and the strict-caller TypeError.

## Review

Adversarial review of ec4ab0c81 (fresh context); every finding fixed:

1. BLOCKER — `tests/issue-7489-function-caller.test.ts` still pinned `null`. Fixed: the pins are `undefined`
   (`undefinedundefinedtruetrue`, `undefinedTE`, `h() !== undefined`), the header and the pin comment say so, and
   the local `pinned` helper is now `agreesWithNode` with a fixed expectation (the helper's `node` parameter) instead
   of a second copy of its body.
2. SHOULD-FIX — the new `undefinedValue` duplicated `builtinUndefined`. Fixed: removed; `native-source-objects.ts`
   calls `builtinUndefined` at all three sites, and the private copy in `ordinary-object-descriptor-definitions.ts`
   and the inline copy in `builtin-function-bodies.ts` fold into it (same directory, no new cycle).
3. SHOULD-FIX — `f.caller === undefined || f.caller === null` passed before and after. Fixed: the line is gone
   from the node-agreement test; a pinned block asserts `undefined` for every read the reviewer probed
   (declaration, expression, named expression, while running, `arguments.callee.caller`, the own descriptor, the own
   key order) and that a bound function, a method and an arrow own no `caller`.
4. NIT — the 152-character comment line is rewrapped to 120.
5. NIT — the byte-identity claim is stated precisely in `## Result`, with the reviewer's A/B.
