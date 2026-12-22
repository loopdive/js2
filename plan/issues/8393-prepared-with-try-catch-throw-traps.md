---
id: 8393
title: "Prepared path: a throw inside try/catch inside a `with` block traps (`unreachable`) instead of being caught"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: bug
area: ir
language_feature: with
goal: ir-full-coverage
sprint: Backlog
related: [8346, 8135]
assignee: "ttraenkler/claude-es5"
---

# A throw in try/catch inside `with` traps on the Prepared path

Minimal repro (sloppy script, `TEST262_COMPILER_PATH=ir`, standalone):

```js
var log = '';
var scope = { f: function () { log += 'w'; return 1; } };
with (scope) {
  try { f(); throw new ReferenceError('x'); } catch (e) { log += 'R'; }
}
// node: log === 'wR'; Prepared: RuntimeError: unreachable
```

The same program with the `try` outside the `with` block (`try { with (scope)
{ ... } } catch (e) {}`) matches node. Nothing about the thrown value matters:
the trap is in the lowering of a `with` block that contains a try/catch whose
try body throws (probe p42 of the fresh-context review of PR #8410, log
`probe-with.log`, on main f7a235c5be and on the PR head alike).

Consequence for #8346: the web-compat call-target shapes (`f() = v`, `f()++`,
`g() = 1`, `for (f() in o)`, `o.m() = 1`) inside `with { try { ... } catch }`
compile and then trap on the PR head where main refused them (`unsupported body
ExpressionStatement shape`), probes p23/p43/p45/p46/p47. The guard was not put in
`webCompatCallTarget`: it would be a branch for another module's defect, and the
control p42 traps without any call target.

## Implementation Plan

- Reproduce with the program above through `runPreparedScript`
  (`tests/helpers/prepared-script-run.ts`), then compare the IR of the try/catch
  with and without the enclosing `with` (object-environment lowering in
  `src/ir/from-ast.ts` and `src/ir/lowering/object-environment.ts`): the catch
  landing pad or the environment restore on the throw edge is what differs.
- Fix in the `with` or try/catch lowering, not in the throw sites.
- Tests: the repro above and the five #8346 shapes inside `with { try { } catch }`
  each match node (`log === 'wR'`).
- Acceptance: no `unreachable` from a caught throw inside `with`; test262
  `annexB/language/statements/with/**` and `language/statements/with/**` keep
  every pass on the IR path.
