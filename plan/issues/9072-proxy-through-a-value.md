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

- `src/ir/program/builtin-prototype-keys.ts`: `Proxy` joins `VALUE_CONSTRUCTORS`. Then
  `dynamic-held-constructors.ts` finds it by its identity: `new` is the existing `dynamicProxyConstruction`, which
  throws the TypeError where a rung calls it. No new module and no new arm.
- `dynamic-held-constructors.ts`: `heldConstruction` goes. It turned a refusal of the construction into an abort, and
  no constructor of the list is refused any more: only `Function` is, and the list leaves it out.

## Acceptance criteria

- `tests/issue-8663-constructor-through-a-value.test.ts` compares proxies made through a value with Node.
- The case of that file that expected an abort for `TypeError` in a program with its own `Symbol` fails on main at
  `4d79badb88`: the construction works there. The case compares with Node now.
- Programs that do not read `Proxy` as a value keep their bytes (`scripts/prepared-byte-identity.mts`,
  805 programs, same main).
- Quality: the family filter loses a case, nothing is added.

## Not part of this

These still abort at run time: `Reflect.construct(Proxy, …)`, `new P(...args)`, a class that extends `P`, and `new` of
a proxy whose target is `Proxy`.
