---
id: 9072
title: "`new` of Proxy through a value on the Prepared path"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: proxy
goal: node-compatibility
sprint: current
parent: 9038
related: [8663, 8039, 9040]
---

# #9072 — `new P(target, handler)` where `P` holds `Proxy`

## Problem

Node's library reads `Proxy` from its `primordials` object, so `new Proxy(…)` there constructs through a value.
`VALUE_CONSTRUCTORS` left `Proxy` out, and the program aborted at the read of `prototype` for an ordinary object.
Found with Node's own test files of `assert` (`internal/assert/calltracker` wraps each tracked function in a proxy),
2026-12-24.

## Implementation Plan

- `src/ir/program/builtin-prototype-keys.ts`: `Proxy` joins `VALUE_CONSTRUCTORS`. The rungs of
  `dynamic-held-constructors.ts` then construct it by its identity with the existing `dynamicProxyConstruction`, which
  throws the TypeError of a call without `new`. No new module and no new arm.

## Acceptance criteria

- `tests/issue-8663-constructor-through-a-value.test.ts` compares proxies made through a value with Node.
- The case of that file that expected an abort for `TypeError` in a program with its own `Symbol` failed on main
  (`008d69d05b` or earlier made it work). It compares with Node now.
- Programs that do not read `Proxy` as a value keep their bytes (805 programs).
- Quality: the family filter loses a case, nothing is added.

## Not part of this

`Reflect.construct(Proxy, …)` still aborts at run time.
