---
id: 7681
title: "Prepared path: indexed arguments reads and writes for simple formals"
status: done
completed: 2026-12-25
created: 2026-11-30
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7354
related: [7664, 7680]
---

# Indexed arguments access on Prepared standalone

A supplied argument in a sloppy function with a simple, unique parameter
list aliases the corresponding parameter. In strict code a read starts from
its original value. Assignment to an omitted index creates an own property
independent of its formal parameter and of the entry count.

## Plan

Plan literal reads and simple writes together. Read the existing actual-count
ABI to distinguish omitted positions from explicit undefined. Reuse parameter
storage in sloppy functions, including captured cells. Give written strict or
omitted positions invocation-local storage. Route access that requires an
inherited property of the materialized receiver to the existing guard.

## Verification

Three of three original ES5 indexed argument cases pass, up from zero on the
length-only parent. The two reads require one strict variant and one sloppy
variant. The store requires sloppy mode. Every pass verifies standalone
IR/WasmGC and reaches the original test through its original harness.

All 51 prepared arguments tests pass. The differential controls cover
argument effects, writes to omitted and strict positions, recursive
invocations, captured parameters and the inherited-property guard.

### Indexed deletion

Deleting a supplied position severs the alias to its sloppy parameter.
A later write creates an independent own property. The undefined comparison
uses the same indexed receiver plan, while unrelated typed indices still
require a bounds proof.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7657 (`05c2923616`, 2026-11-30); covered by `tests/issue-7562-prepared-arguments.test.ts`.
