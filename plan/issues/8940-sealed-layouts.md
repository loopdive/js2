---
id: 8940
title: "Sealed layouts: which constructors make objects with fixed, typed fields, proven before lowering"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8839, 8869, 8606, 8942, 8943]
assignee: "ttraenkler/claude-octane"
---

# Which objects can be structs

## Problem

An experiment (2026-12-23, richards and deltablue compiled at five proof stages) showed that a field whose type is
proven is worth a factor of three, and that nothing less reaches V8. The compiler has no fact that says "every object
of this constructor has these fields, and this field is always a number".

## Implementation Plan

- `src/ir/program/sealed-layouts.ts`: the result, without AST. For each constructor a layout or the reason against it;
  for each member access the constructors that reach it; for each function with known callers its types.
- The analysis of 8869 gives the values. It moves to `src/ir/analysis/object-flow/` first.
- Conservative: what is not known is open. One unproven use of one object leaves its constructor open.
- Nothing consumes the facts yet, they are computed only when asked for, and the modules stay byte-identical.
- **Quality criterion:** the proof reads the finished flow and does not evaluate code a second time; each refusal is one
  row; no module above 400 lines.
- **Check:** a test runs programs with every claim checked at run time, on the benches and on hostile small programs.

## Result (2026-12-24, on main 685d94bc61)

`sealedLayoutsOf` in `src/ir/analysis/object-flow/sealed-objects.ts` gives the facts. Nothing calls it yet.

| Program | Sealed | Why the others are open | Processor time |
| --- | --- | --- | --- |
| richards | 9 of 9 | | 0.6 s |
| deltablue | 11 of 12 | `Inheriter` is made by a helper that runs once per class | 0.6 s |
| crypto | 9 of 9 | | 2.5 s |
| splay | 2 of 4 | a field has its default on the prototype | not measured |
| raytrace | 2 of 3 | `Class.create` makes all classes with one function | 1.1 s |
| Acorn 8.16 | 7 of 11 | accessors on the prototype, `for in`, a test of a RegExp on the instance | 8 s |

`tests/issue-8940-sealed-layouts.test.ts` runs hostile programs and, where the sources are there, the benches, and compares
every object, access, parameter and result with the claims. None was wrong.

### Limits

- The unit is the function in the source. One function that makes several constructors stays open.
- A field that holds both null and undefined, or numbers and strings, is `dynamic`.
- A name declared at the top of a script is also a property of the global object. Where the script may write there, what
  the name holds has left the program. Modules do not have this.
- An export hands its value to code outside. ES2015 classes stay open.
- Which properties the built-ins have is read off the engine that runs the compiler.
- `SealedMethod.target` is not filled yet.
