---
id: 10973
title: Keep throwing preparations and allocating calls after earlier property writes
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: performance
related: [10370, 9698, 7837]
---

## Problem

The fresh object write grouper treats an instruction that touches no
memory as safe to run before a preceding assignment. Such an instruction
can throw. A setter on the ordinary path must still run before that throw.
An allocating runtime call can also split a longer constructor fill.
On b9bfd629fe78, Fresh in the existing Boolean fill test emits a
three-field fill instead of the four-field prefix before the object
creation. JavaScript output for that test still agrees.

## Implementation Plan

- Check operand motion in src/ir/program/dynamic-fresh-ordinary-record.ts
  before selecting the distinct-value initializer. Keep the existing
  literal and boxing rules. Preserve nonthrowing inline vector creation.
- Mark conversions that can call user code in the common dynamic operation
  table and check the effect contract.
- Exercise ordinary writes around potentially throwing and allocating
  calls, and check that movable values can still form a group.
- Run the original wide Boolean fill test unchanged, along with the
  fresh ordinary record tests. Compare representative constructor groups
  on TypeScript and Acorn fragments. No whole-program claim from snippets.

## Result

On 2027-01-01 against b9bfd629fe78, Fresh regains its four-field fill.
The shared operation table accounts for calls through string conversion,
JSON serialization and object tags. The write grouper uses the common
purity check and keeps allocating calls in place. A fixed vector of
evaluated elements can still be prepared once.

The seven focused suites passed all 211 distinct tests. The colliding-key
test also checks key order on the borrowed receiver so it exercises the
ordinary initializer even with sealed layout inference. The original Wasm
assertions remain in place. Type checking and the code size budgets passed.
