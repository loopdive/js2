---
id: 8397
title: "Prepared IR path: %Iterator% as a constructor, and its global name"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8358, 8371]
---

# #8397 — %Iterator%'s [[Call]] and [[Construct]]

## Problem

#8358 made %Iterator% a realm function, but without the steps of §27.1.3.1. On that branch, 2026-12-22:

- `Iterator()` and `new Iterator()` must throw a TypeError. Both end in the named abort "call through a value of a
  built-in the realm cannot call".
- `Reflect.construct(Iterator, [])` must throw it too. It ends in "Reflect.construct of a built-in target".
- `class C extends Iterator {}` must construct an ordinary object with `C.prototype`. `super()` ends in "super() of a
  realm built-in constructor other than Object".
- The global name `Iterator` is a compile error ("identifier "Iterator" is not in scope"). test262 binds it by a shim.

## Implementation Plan

To be written before the code. Acceptance: the cases above agree with node; `Iterator` is a realm read like `Map`.
