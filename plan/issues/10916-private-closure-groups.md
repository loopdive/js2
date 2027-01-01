---
id: 10916
title: Share private closure groups with identical lifetimes
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [10433, 10570]
---

## Problem

The checker repeatedly creates local functions. The second grouping pass
excluded private declarations as soon as they formed an exact group or
belonged to a cycle. These groups can have the same escaping holders
and the same call signature as another private declaration.

## Implementation Plan

Use one bounded packer at both stages. Keep exact groups intact. Fill
the previous nonrecursive matches first so a large cycle cannot split a
pair. Join only groups of direct-call-only declarations when every member
has the same known retaining set. An empty set is valid. An unknown set
prevents widening. Keep the existing 128-field limit and per-call allocation.

## Verification

The mixed factory in tests/issue-10433-direct-environments.test.ts exercises
two active instances, an identical capture pair, mutual recursion and a
cycle spanning two arities. The owner emits three function references
instead of five. A second holder retaining only part of a group prevents
it from absorbing the next declaration.

On 6e7d1ec9a2f0 and the patch, the corresponding standalone probe returned
60700537 in JS, Linear, WasmGC and native LLVM. With a module driver the
Linear binary changed from 10,218 to 10,075 bytes, WasmGC from 22,197 to
22,159 and the native executable from 73,104 to 73,024. Timing varied
substantially across 24 pairs. No speed claim.

Replaying archived pre-specialization TypeScript IR for 58 owners weighted
by recorded calls projects 58,540 to 53,593 closure creations and 869,304
to 846,712 captures. Reference cells increase from 36,558 to 37,284 in
that projection because checkTypeRelatedTo keeps one more back edge.
The replay used an older graph and bypassed allocation validation. Real
program tests use IR_VERIFY_ALLOC=1. A full checker comparison remains open.
