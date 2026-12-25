---
id: 7768
title: "Read a function's internal slots after authenticating the receiver once"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7684
depends_on: []
related: [3518, 7736, 7767]
assignee: "ttraenkler/codex"
---

# Read the prototype and initial name of an authenticated function

Acorn's finishNode reads three properties when it calls finishNodeAt.call.
On the Dec 3 standalone integration build including PR #7805, a self-parse of
Acorn 8.16.0 reached each read 32,468 times. The parser's two data fields took
the ordinary fast path every time. The call property required two own-property
lookups and a prototype step every time.

Across the entire parse, the builtin getPrototypeOf helper accepted 53,317
source closures. After authenticating each receiver, it compared it against
139 builtin singleton references. Two warmed parses gave identical counts of
7,411,063 redundant identity comparisons each.

## Change and verification

The function matcher already verifies the singleton identity, realm and call
signature. It returns zero for an invalid receiver, a one-based ordinal for
a builtin, and the next ordinal for a source closure. Use that result directly
in a Wasm branch table. Each builtin arm reads the live slot of the authenticated
receiver. The source and invalid arms preserve their existing behavior.

An earlier experiment replaced the identity checks with layout checks. The
optimized Acorn module still tested the same Wasm type 139 times. The branch
table removes that second scan in both raw and optimized emission.

The focused runtime test exercises two layout configurations. It checks a
mutable prototype and rejects cloned, foreign and bare metadata carriers.
Seven source controls compare the baseline and candidate for inherited,
shadowed and replaced call methods, returning and throwing accessors, and
source and builtin prototypes. The controls compile to changed Wasm and pass
on both integration builds. A separate fixture produced byte-identical direct
standalone and JS-host binaries.

A 32-file Test262 replay covered Function.prototype.call and Object and Reflect
getPrototypeOf. Both integration compilers had the same 20 passes, nine compile
errors and three failures. Twenty-three files changed binary size. On clean
upstream main and the PR, the broad native-builtin suite had the same four
failures in its two getter/reentry cases under both fixture layouts.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7806 (`68b21258cf`, 2026-12-04).
