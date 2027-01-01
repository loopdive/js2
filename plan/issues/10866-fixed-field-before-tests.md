---
id: 10866
title: "A read of a fixed field asks for the field before it tests for proxies"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: codegen
goal: performance
sprint: current
related: [9685, 9597, 10713]
assignee: "loopdive/claude-tsc"
layer-budget-allow-output:
  count: 114
  reason: "2027-01-01: the first step that moves the field in front of the type tests. The recognizer of these tests moved out of wide-record-runs.ts and is shared; nothing else in this layer does the same and could go."
---

# A read of a fixed field asks for the field before it tests for proxies

## Problem

`node.kind` in a program with a proxy is `is_proxy(node) ? slow : is_object(node) ? __read_fixed_field_3(node) : slow`. In machine code
these are about five checks (does the program have proxies yet, the tag of a proxy, the range of object tags, the tag of a wide record,
whether the field has a value), and only the last two decide the normal case: a wide record with a value in its fixed field has an own
data property, which answers the read whatever its prototypes are, and is no proxy itself.

## Implementation Plan

- `wide-record-fixed-first.ts` (new) runs after `useFixedFields` has put the fixed readers in. It finds the tests around such a call
  and puts `__read_fixed_field_N_first` in front, which answers the value or null. Only on null do the tests run, and then the read for
  any key, which does not ask for the field again.
- `wide-record-receiver-tests.ts` (new) recognizes these tests. It comes out of `wide-record-runs.ts`, which had its own recognizer
  for assignments and now uses this one.
- `fixedAccess` makes both readers from one body. The training run keeps counting hits in both.
- Acceptance: the answers are those of node for proxies of records, records below a proxy, accessors, deleted keys, null and
  undefined; the code asks for the field first and only once.

## Result

Linear backend, `clang -O3` without training, a loop over a list of 64 nodes with four field reads per node (2027-01-01, main
1f04a92fd0, medians of 6): 7.68 ns to 6.02 ns per node. Node 25.9 takes 2.5 ns.

Reads that never find a value there (a null field and an inherited accessor) take as long as before, 17.2 to 17.9 ns against 17.4 to
19.4. That program is 1.3 % larger (652 to 661 KB).

A training run now also counts the reads of a record below a proxy, which took the slow path before.
