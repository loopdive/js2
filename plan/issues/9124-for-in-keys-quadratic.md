---
id: 9124
title: "for-in over an object takes quadratic time in its keys"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: low
task_type: performance
area: runtime
language_feature: for-in
goal: performance
related: [7377, 8045, 8150]
---
# #9124 — for-in over an object takes quadratic time in its keys

## Problem

`js.object.for-in-keys` compares each key with every key seen before it, to skip those an object nearer to the start of the
prototype chain has. A program that counts 701 words in an object and lists them spends 44 % of its time there
(Prepared path, main 9b3145dd9, 2026-12-24, V8 profile of the WasmGC module).

## Implementation Plan

An object lists each of its keys once (`[[OwnPropertyKeys]]` has no duplicates), so only the keys of the objects before
it on the chain can hide one. In `src/runtime/wasmgc/values/own-key-walk-bodies.ts`, `buildForInKeysDefinition` takes the
length of `seen` when an object's list is made, and compares with the keys up to there: with none for the object itself,
and for its prototypes with those of the objects before. Making the list may itself mark keys as seen (a prototype
whose built-in keys the realm does not store), so the length is read behind it.

Structure: `argumentVectorEach` gets the position to stop at as a parameter; no second loop.

Acceptance: the order and the hiding rules of the existing tests hold on both backends; 20,000 keys are listed at once.

## Result

The word count program, 200 rounds, 4-core cloud machine: 1,379 to 684 ms (WasmGC), 1,010 to 460 ms (linear).
Listing what the object itself holds is linear in its keys; inherited enumerable keys are still each compared with all
keys before them, which are few in practice.
