---
id: 9205
title: "Reuse the memory of objects that nothing keeps, proven ahead of time"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8381
related: [8531, 8944, 8948, 9150, 9183]
assignee: "ttraenkler/claude-acorn-memory"
---

# Reuse the memory of objects that nothing keeps, proven ahead of time

## Problem

On linear memory an object stays until a call from the host or a pass of a loop ends (ADR 0017). Acorn makes a
`DestructuringErrors` for each expression, hands it to the functions it calls, and never looks at it again. Nothing on
the level of the neutral program shows that: every property read there may call a getter, and so any function.

## Implementation Plan

The points-to analysis ([8944](8944-known-types.md)) follows every object through all calls already, and instances of
its proven constructors are records ([8948](8948-sealed-instances-as-structs.md)).

- **Proof**, `src/ir/analysis/object-flow/temporaries.ts`: an instance is temporary when each expression that can have
  it as its value uses it in one of a few ways, each of which ends with the function that ran `new`: a field access, a
  test, a store in a local that no other function names, an argument or the `this` of a function of the program. Every
  other use counts as keeping it, so a use that nobody thought of costs memory and not correctness. Code that runs in
  steps (generators, async functions) keeps what it touches.
- **Mark**: `SealedConstruction.isTemporary` goes with `class.new` to a mark on the neutral `record.new`. WasmGC drops
  it, so its output does not change.
- **Reuse**, linear only: a function gives each such record that it made outside loops to a list per type at its one
  exit, and the next marked `record.new` of the type takes it from there. The list link lies in the unused count word
  of the block, so a dead block still reads as a record.
- **Regions**: what is allocated since a region began must lie behind its start. The lists are emptied whenever a start
  moves up or memory is given back, so no reused block is older than the innermost region.
- Not given back, and freed later as before: records made in a loop, and those of a function that ends with an
  exception or a tail call.

Acceptance: one whitelist and no second model of calls; a test for each way of keeping an object; Acorn's trees
unchanged; WasmGC output byte-identical; memory and time measured before and after.

## Result

- The same on 2026-12-25 with issue 9183 and `claude/initialized-names` at d15c615fbd merged: 6,359,472 to 6,013,320 bytes
  (5.4 % less). A region that is tried less often empties the lists less often.
- Acorn parsing its own 230 kB, linear memory, one call: 6,919,400 to 6,619,048 bytes (4.3 % less). Time: 77.0 and
  78.5 ms (median of 100 interleaved runs, minimum 74.2 and 74.5), which is no difference. 23 of 23 syntax trees exact.
- As ordinary objects the `DestructuringErrors` took 0.51 MB, 8 %. As records they take 0.30 MB, and all of
  that is saved but for the few that are in use at once.
- A recursion of two million calls that each make one instance: 64 MB instead of 400 MB.
- WasmGC: 805 programs and Acorn byte-identical.
- One function with 120 instances and 120 returns: 42.8 to 45.9 kB.
- A recursion like Fibonacci's with one instance per call: 335 to 311 ms, 224 MB to one page.
- 11,000 random programs in which each object that the analysis calls temporary is destroyed when the function that made
  it ends (on a JavaScript engine): no answer changes. Destroying all instances changes 41 of 1,255 answers.
- 100 random programs on linear memory answer as the engine does. Without emptying the lists one of 67 traps.

## Review

An agent with fresh context found, all fixed:

- A wrong answer. In sloppy code `arguments` shows what a parameter holds, so `d = new D()` on a parameter outlives the
  function where its `arguments` do. The proof looked only at the values that calls pass. Three tests.
- A wrong proof that nothing could reach yet: `super.x` in an arrow function keeps `this` without spelling it.
- The same `super` in a computed key: the key of a method runs with the code around the method. Three helpers had that
  wrong and share `codeAround` now.
- Each `return` had the whole code that gives memory back: 181 instead of 43 kB for 120 instances and 120 returns. Now
  all of them lead to one place.

`f.arguments`, the property of a sloppy function, is not followed; linear memory traps on it with and without this.
