---
id: 11066
title: "Objects made by a run-time text do not inherit what the program adds to Object.prototype"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bug
area: runtime
goal: npm-library-support
sprint: Backlog
related: [10218, 11039]
layer-budget-allow-built-ins:
  count: 115
  reason: "2027-01-02: QuickJS has to learn what the program adds to the built-in prototypes, and this code had no part that compares them. prototypes.ts is that part; nothing in the library does the same, so there is nothing to take out."
---

# #11066 — Objects of a run-time text inherit what the program has put into the built-in prototypes

## Problem

```js
Array.prototype.last = function () { return this[this.length - 1]; };
const list = new Function(textOfRunTime)(); // return [1, 2]
list.last; // undefined, in Node the method
```

QuickJS runs such a text (#10218), and it has its own `Array.prototype`. The program has a proxy for `list`, which asked
QuickJS for every property. So it did not find what the program had put into its own prototypes, although
`Object.getPrototypeOf(list) === Array.prototype` held.

`ajv` writes its validators at run time, and its tests use chai's `should`, a getter on `Object.prototype`. Measured
2027-01-02 with `tests/dogfood/own-tests/run.mjs --package ajv --only spec/options` on main with PRs 10821, 10824 and
10826: 118 of 137 tests pass, and 17 of the 19 failures read `should` of an object from a validator.

## Implementation Plan

The two prototypes are one object to the program, so QuickJS gets in its own what the program adds to the other. Then
QuickJS's lookup gives the answer: inherited getters and setters, own properties that hide them, `Object.create`, proxies
of a text, and the text's own code.

- New `src/stdlib/run-time-code/prototypes.ts`: `Prototypes` notes the names that the built-in prototypes have before the
  program runs. Later ones are additions, and QuickJS gets them, their changes and their deletion.
- It gets them before each text, and when a lookup of the program finds nothing.
- What was there from the beginning stays each side's own, also where the program replaces it: many methods work on objects
  of their own side only, and both sides of the membrane use them.
- `Membrane.handlerOf` gives `Prototypes` the operations that proxies use, and `replaceStandIn` uses it too.
- `fieldsOf` reads only a descriptor's own fields, so `Object.prototype.get = …` does not get into it.

Two earlier versions were given up after reviews. The first looked the additions up in the proxy, which is wrong for
proxies and null prototypes of a text, and for the text's own objects. The second also carried replaced methods over: a
wrapped `Object.prototype.toString` broke the texts, and each text took ten times as long.

### Acceptance criteria

- Node's answers for getters, setters, methods, `in`, and properties deleted again, on both targets.
- Reading a value that the object has takes no longer.
- No list of names, and no second way to look up a property.

## Result

Tests: `tests/issue-11066-prototypes-of-run-time-objects.test.ts`, `tests/issue-10218-run-time-texts.test.ts`.

In ms, main / now, best of 3 on one busy machine, so within about 30 %: 500 texts 41 / 58, 500 direct evals 67 / 74, 5,000
reads of a number 49 / 48, of a list's method 214 / 225, of a missing name 45 / 73, 5,000 writes 51 / 80. A missing name and a
write may concern an addition, which is looked for in each prototype.

Left: what `docs/run-time-code.md` lists as its limits.
