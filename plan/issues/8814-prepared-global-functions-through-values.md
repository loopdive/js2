---
id: 8814
title: "Prepared path: parseInt and parseFloat are function values of the realm"
status: done
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
horizon: s
assignee: ttraenkler/claude-octane
related: [7697, 8213, 8572, 8612, 8826]
# 2026-12-24: the catalog lists every intrinsic; the two functions are 8 lines of rows, a member list and selectors there.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8814: parseInt and parseFloat as values on the Prepared path

## Problem

The realm holds the URI functions (#8572) and `escape` / `unescape` (#8612) as function values, but not `parseInt` and
`parseFloat`: a program that reads one of the two names without calling it is refused. Octane's earley-boyer has
`var sc_truncate = parseInt;`, code-load has `split('').map(parseFloat)`.

This replaces a first version that was based on PR 8298 (#8213) and also covered `isNaN` and `isFinite`. It needs no other
open PR.

## Implementation Plan

The two functions join the mechanism of their six siblings; there is no new module and no second parser.

1. `src/shared/contracts/realm-string-functions.ts`: `REALM_STRING_FUNCTION_NAMES` is the one list of the global functions of
   a string, and all of them are held as values. `HELD_STRING_FUNCTION_NAMES`, the list without the two parsers, goes away.
   `isNumberStringFunction` names the two that answer a number.
2. `src/runtime/contracts/native-realm-catalog.ts`: the two get native rows and selectors like their siblings, and `Number`
   holds them as modelled members; their entry in `realm-unlisted-members.ts` goes away.
3. `heldStringFunction` (`builtin-method-algorithms.ts`) converts the radix (ToInt32) and boxes the number. A direct call
   keeps its typed answer (`preparedTypedConversionCall`).
4. `source-plain-objects.ts`: a program that reaches one of the two through `Number` (`N.parseFloat(s)`, a descriptor) holds
   the functions like one that names the global.
5. ToInt32 of a Number moves from `dynamic-atomics.ts` to `dynamic-number-steps.ts` and serves both.

Acceptance:

- `tests/issue-8814-parse-functions-as-values.test.ts` agrees with node.
- Programs that hold neither function as a value are byte-identical.
- Code quality: one list of the functions, no second parser, no copy of a conversion.

## Result

Measured 2026-12-24 against main a31fe50bea.

- Octane's earley-boyer compiles, initializes, runs and tears down. On main it is refused: `parseInt` is not in scope in
  the module's top-level code.
- `scripts/prepared-byte-identity.mts`: all 805 programs are byte-identical.
- Older tests that pinned the refusal of the two names (#7697, #7350, #7354, #7561, #8812, #8826) now pin node's answer or name another
  function. `Array.fromAsync = 1`, which #8812 expected to be refused, compiles on main since #8415; the row is gone.

## Not covered

- `isNaN` and `isFinite` as values (#8213), and `eval` called through a value.
- A named member read of the global object (`globalThis.parseInt`; a computed key works) and a write of its property stop by name, as for the six
  siblings.
- A program that assigns the bare name (`parseInt = f`), or declares it at top level, beside a read of the global refuses
  that read (`pristineBuiltinGlobal`); `Number` and `String` behave the same.
