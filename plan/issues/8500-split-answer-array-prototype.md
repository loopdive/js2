---
id: 8500
title: "The answer of split lacks Array.prototype's methods where the program makes no other array (Prepared)"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7557, 8431]
---

# #8500 -- The answer of split lacks Array.prototype's methods (Prepared)

## Problem

On main b8631823f1 the Prepared path stops these programs, because nothing else in them makes an array:

| Program | main |
| --- | --- |
| `"xax".split("a").join("-")` | refused: "js.closure.call:1 in a program that creates no function value" |
| `"b,a".split(",").sort().map(function (x) { ... }).join()` | a trap that names no reason |
| `for (var x of "b,a".split(",")) n++` | aborts by name, "whose iterator the realm does not run" |

The trap comes from `__call_fn_method_0`. The source scan (`source-plain-objects.ts`) reserves the Array family for an
array literal, `Array`, `Object.keys`, a match and others, not for `split`. So a method call on the answer gets no
arm for Array.prototype's methods, although the realm holds them; it calls the value `join` it read, and the dispatcher
of calls has no way to run a built-in there.

## Implementation Plan

- `programObjects` reserves the family where the source spells a member `split`, next to the rule for a match. The
  scan knows no receiver types, so an own method of that name counts as well.
- Quality criterion: one rule at the place that holds the others, no new state in the scan.
- Correctness: the programs above agree with node; no census file loses its pass.

## Result

RESULT

### The trap without a name

The dispatcher's arm for a built-in it cannot run is a bare `unreachable` where no built-in caller is installed. This
issue removes the way `split` led there, not the arm: `Object.entries({ a: 1 }).map(function (e) { ... })` still ends
in it. Naming it is #8501.
