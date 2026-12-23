---
id: 8481
title: "Prepared IR path: weak collections that do not keep their keys alive"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: hard
task_type: implementation
area: ir
language_feature: weak-collections
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [8385, 8482]
related: [7933, 8458]
---

# #8481 — WeakMap and WeakSet entries on the key

## Problem

A weak collection on the Prepared path holds its keys and values strongly (#7933, "Design decisions"), so nothing it
ever held is freed while it lives. No program can observe that without a collector's callback, but its memory grows.
The times of the linear lookup are in #8482, whose index serves the weak collections too.

## Direction

The key object holds the entry, in the list where #8385 and #8458 keep its private elements: a node with the
collection's identity and the value. The entry then dies with the key.

To settle in the plan:

- If the collection dies first, its value stays until the key dies. That is the cost of having no ephemerons.
- A lookup is linear in the collections that hold the key. An object in thousands of weak collections needs an answer.
- A Symbol can be a weak key (CanBeHeldWeakly, §9.14) and has no list. Today it is refused.

## Acceptance

Times no worse than with #8482's index, the weak rows of `tests/issue-7933-*.test.ts` unchanged, and a program that adds
and drops keys in a loop keeps a bounded heap.
