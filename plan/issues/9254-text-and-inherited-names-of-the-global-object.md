---
id: 9254
title: "Prepared path: the global object as text, and stores to names it inherits"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: feature
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 7608, 8376, 8751]
---

# #9254 — the text and the inherited names of the global object

## Problem

On the IR path (measured 2026-12-25)

- `String(this)`, `"" + globalThis` and `Object.prototype.toString.call(this)` stop the program: the tag of the global
  object was left to a host, which a standalone program does not have;
- `toString = f` in a Script does not compile: `assignment to undeclared identifier "toString"`. The name resolves, for
  the global object inherits it from `Object.prototype`, and the store creates an own property (§9.1.1.2.5).

Two ES5 files of test262 need both: `built-ins/String/prototype/split/checking-by-using-eval.js` and
`built-ins/String/prototype/match/S15.5.4.10_A1_T3.js`. They also need the `eval` work of PR 9003.

## Implementation Plan

- `dynamic-object-tag.ts`, `absent-symbols.ts`: drop the global object's two special cases. It is an ordinary object
  (§9.3.4), so its text is "[object Object]", as in a new context of `node:vm`. Node's main context answers
  "[object global]", which its host adds.
- `script-var-properties.ts`: a store to a name that `inheritedGlobalKey` answers for creates a property like any other
  unbound name; a read then asks the global object, which finds its own or the inherited one.

Acceptance: node's `vm` context and the program agree on each form; no file of test262 that names the global object's
conversions is lost. Code quality: the change removes more code than it adds.

## Result

Measured 2026-12-25 on the IR path, standalone, on top of #9196 and #9229 (PRs 9080 and 9111): of 38 files of test262
that name the global object's conversions, 34 pass. Two of the others are the files above, which wait for the `eval`
work of #9259; the last two (`String/prototype/normalize/return-abrupt-from-this*.js`) fail on main 3c14229844 too.

Older tests that expected the abort, the host's tag or the refusal now compare with node: 7586, 7608, 7609, 7737, 8376,
8751 and 9090.

Limit: a write through another name of the global object (`var g = globalThis; g.toString = f; toString()`) still refuses
by name.

Tests: `tests/issue-9254-global-object-text.test.ts`.
