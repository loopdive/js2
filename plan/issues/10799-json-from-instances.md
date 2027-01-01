---
id: 10799
title: "JSON.stringify writes instances of classes the direct way"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler, runtime
language_feature: objects, classes, json
goal: performance
layer-budget-allow-built-ins:
  count: 25
  reason: "2027-01-01: the walk over a prototype chain is new (buildJsonPlainPrototype); the four fixed tests of prototypes that it replaces are already taken out here"
layer-budget-allow-output:
  count: 50
  reason: "2027-01-01: compact records had no way to JSON at all (compact-record-json.ts); what wide and compact records share is one module, and six copied loops and a copied signature test over the program's functions are folded here"
related: [9239, 9448, 9991, 10772]
origin: "Left open by #10772 (project lead: overtake V8)."
---

# #10799 — Instances of classes as JSON

## Problem

The direct writer of plain data (#9239) takes an object only if its prototype is %Object.prototype%. One instance of a
class sends the whole text to the general algorithm. 200 instances with five fields took 136 µs on WasmGC and 125 µs on
linear memory, V8 25 µs; of a derived class 158 and 137 µs, V8 29 µs.

A small program with classes also has compact records (#9991) instead of wide ones, and only wide ones have a way from
their shape to JSON (#10772). The writer's own way reads the property table, which turns a record into an ordinary object
for good: the reads that follow got 30 to 55 % slower.

## Implementation Plan

1. `json-plain-bodies.ts`: one function, `buildJsonPlainPrototype`, answers whether an object inherits from ordinary
   objects only and no `toJSON`. It walks the chain. No code of the program runs while the writer works, so the last
   prototype that it accepted stays in the writer's state and the next instance takes one comparison. Objects, arrays and
   records all ask it; the fixed tests for %Object.prototype% and %Array.prototype% go.
2. `record-json.ts` (new) holds what a wide and a compact record share: the guard, the prototype, one member, the end, and
   the way in front of the writer of an object. `wide-record-json.ts` shrinks to what its shape needs.
3. `compact-record-json.ts` (new): the members of a compact record, from the slots. Its shape keeps the quoted names
   (`quotedField`), only in programs that have the writer. Names are quoted before the first member is written: a name that
   the writer's own way must see (longer than 64 units, possibly `toJSON`) sends this one object there, not the whole text.
4. `record-table-reads.ts`: `functionRewriter` replaces the six copied loops that changed functions of the program by their
   index; `setterType` (`operand-start.ts`) replaces two copies of the same signature test.

## Acceptance criteria

- The same texts as node on both backends: own and inherited fields, accessors, `toJSON` on any level of the chain and
  added later, prototypes that are a Proxy, null or changed, subclasses of built-ins, frozen and changed instances.
- An instance that was written is still a record: reads after writing are not slower.
- No loss for parsed objects, literals, lists and texts.
- Quality: no second copy of the steps of a member; the sibling modules of both kinds of records have the same shape.

## Result

µs for 200 objects, fastest of several rounds, 2027-01-01, against main 32bf50f12d, equal texts:

| Program                      | WasmGC before | after | linear before | after | V8 |
| ---------------------------- | ------------- | ----- | ------------- | ----- | -- |
| class                        | 136           | 24    | 125           | 21    | 25 |
| derived class                | 158           | 27    | 137           | 23    | 29 |
| constructor function         | 102           | 16    | 94            | 13    | 19 |
| class, wide records          | 133           | 29    | 125           | 23    | 25 |
| derived class, wide records  | 149           | 32    | 139           | 24    | 29 |

Reads of the instances after writing: 4.3 and 3.3, as before. Parsed objects, literals, integers, decimals and texts move by
−11 to +5 %, in both directions (literals +5 % on WasmGC, +2 % on linear memory). A module with the writer grows by 2 kB.

A fresh-context review compared 16,000 random steps and about 100 hand-made programs with node and found no difference. It
found that one instance with a name of 65 units sent the whole text to the general algorithm (189 µs, main 160); that
case takes 48 µs now.

Tests: `tests/issue-10799-json-from-instances.test.ts`.

## Limits

- Objects with a getter, an index as a name, a `toJSON` or an exotic prototype still take the general algorithm, and with
  them the whole text.
- Object literals stay at twice V8.
