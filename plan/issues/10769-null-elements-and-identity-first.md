---
id: 10769
title: "Octane's EarleyBoyer: null elements are read in one step, === asks for one reference first"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays, equality
goal: performance
sprint: current
related: [9598, 10313, 10455, 10747, 7682]
assignee: "ttraenkler/claude-octane"
---

# Octane's EarleyBoyer: null elements are read in one step, === asks for one reference first

## Problem

EarleyBoyer takes 10.9 ms per run at the least, V8 3.6 ms (2026-12-31, main 50839c28ae). Changes by hand in the Wasm of the
three functions that take 60 % of the time showed two causes worth a change:

- `symbol_record[1]` reads the lemmas of a symbol from `[symbol, null]`. Most symbols have none, and a null element was a
  miss: the read then looked the key up in the property table and went through the full Get.
- The program compares symbols with `===`, and most of them are one object. `__js_strict_eq` asked whether the values are
  null, strings or small integers before it compared the references.

Little or nothing brought: no stack check, one test of the prototype per allocation, no check of the realm's start, no null
check of the callee, fields stored with the allocation, no version for numbers.

## Implementation Plan

- `js.object.dense-element` answers undefined where it finds none, so null is an element. An undefined element takes the full
  Get, as a null one did. `denseElement` in the IR gives the element together with the test, so its three users agree.
- `buildObjectSameValueBody` asks for one reference before all families of the native carriers. What follows then only
  compares different references: objects and pairs of small integers are unequal at once.
- Every caller of `buildObjectSameValueBody` names its number rule, so the older dispatch by pairs goes.
- Quality: the probes share one shape (`probe`), no function has a flag for the kind of miss, no arm asks again what the
  first test settled.
- Acceptance: EarleyBoyer gets faster, no other Octane program slower; reads of null, undefined, holes, frozen arrays and
  proxies and all pairs of kinds under `===` answer like Node.

## Result

Least time per run of six processes, in turns with main, on the same box (2026-12-31): 10.9 ms on main, 9.1 ms here. Richards,
DeltaBlue, RayTrace, Crypto, NavierStokes, Box2D and Splay stay within their noise.

An element that is undefined pays for it: 1,000 elements read 3,000 times take 30 instead of 13 ms by index and 24 instead of
14 ms by `for`-`of`, while null takes 18 instead of 48 and 15 instead of 24 ms. A list seldom holds undefined; to tell it from
a miss would take a value of its own.

V8 remains at 3.6 ms. The rest is spread over type tests and calls of the three functions.
