---
id: 7679
title: "Prepared path: restricted arguments property on function values"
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
related: [7489]
---

# Restricted arguments property on Prepared function values

The Prepared path refuses reads and writes of `f.arguments` because the
ordinary object runtime cannot supply the live arguments object that V8
exposes for sloppy plain functions. Strict functions instead inherit an
accessor whose getter and setter throw a catchable `TypeError`.

## Plan

Rebuild the read and write behavior from PR #7505 on current main. Use the
existing ordinary realm access for the restricted accessor. Guard a function
with an own `caller` at runtime, since the realm installs that read-only key
on sloppy plain functions. The guard also conservatively aborts when a
program defines that key on a strict function. Use the same guard for reads
and writes. The implicit binding inside a function body is tracked separately.

## Verification

The two focused suites pass all 34 tests. They cover strict declarations and
expressions with Node comparisons, sloppy declarations and expressions with
runtime-abort assertions, and a strict function given an own `caller`.
Type checking, import layering, import cycles and size gates pass.

The original ES5 Test262 file `language/statements/function/13.2-26-s.js`
went from 0/1 to 1/1 verified runtime passes. Both runs used its original
harness, the required `noStrict` variant and standalone IR/WasmGC.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7649 (`702d3d9bcf`, 2026-11-30); the test262 file it names passes in the standalone baseline of 2026-12-25; covered by `test262/test/language/statements/function/13.2-26-s.js`.
