---
id: 10885
title: "The analysis knows the few texts that a value can be"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
depends_on: [10835]
related: [10757, 9698, 9943, 10719]
layer-budget-allow-middle:
  count: 275
  reason: "2027-01-01: types for texts, what the language's functions make of them and decided comparisons are new; step 2 of #10757"
layer-budget-allow-output:
  count: 26
  reason: "2027-01-01: the bound on the steps of one search, beside the two bounds that share its parts"
---

# #10885: The analysis knows the few texts that a value can be

Step 2 of the design in #10757 (animation in three.js).

## Problem

`PropertyBinding` of three.js cuts the name of the field that it animates out of a text, and looks it up:

```js
const matches = /^.*\.([^.]+)$/.exec(trackName); // ".position" gives "position"
const property = targetObject[matches[1]];
```

For the analysis that was any key of any object. So no class of an app with animation got fixed fields.

## Implementation Plan

- `object-flow/texts.ts` (new): the type of a value that is one text (`exactly`), up to eight of them for a value
  (`MOST_TEXTS`) and for an access over all its calls. What is more, or stands beside any other text, is "string" as before
  and keeps only what #9698 asks for (has to do with "constructor" or `__proto__`).
- **Changed against #10757:** instead of a second kind of type ("cut out of one of these") the language's own functions run
  at compile time where everything they get is known: `+`, templates, every method of strings that makes a text of texts
  alone (`madeByMethod`), `RegExp.prototype.exec` and `source`.
  That gives exactly "position", and not every name that is a part of ".position".
- `built-ins/patterns.ts` (new): the pattern of each RegExp of the program. `compile`, code outside, the flags `g` and `y`
  end it, and so does a search that may take more than 100,000 steps (`isSoonSearched` counts all ways through the
  program of js2's own engine, as `(a|a|a)*b` takes three times as long for each further character).
- `conditions.ts`: `k === "a"`, `switch (k)` and `k === undefined` are decided where no text of `k` is that one.
- `textsOfKey` and `namesPassed` (#10719) stay: in an audit, which follows no texts, and with `guardKeys` they are all
  that tells the key.
- An access keeps at most eight texts over all its calls. Once the analysis has to take "constructor" for a key that any
  text can be (`Growth.everywhere`), nobody asks a text for it any more, and the marks of #9698 are left away.
- Quality: one module for text types, one class (`LeadingKeys`) that makes them, no name of three.js.

## Result (2027-01-01, on PR 10639's head)

- In the unchanged app the keys of `this.targetObject[this.propertyName]` are `position`, `quaternion`, `scale` and
  undefined. The app is not faster yet: the classes are refused for the reasons that step 3 (#10886) removes.
- Work of the analysis, calls that it follows, before and after: Acorn's module 1,209,567 and 1,209,490, Acorn as a
  script 1,227,722 and 1,242,080, semver none. Esprima as a script, without the limit of 2,000,000: 1,154,506 and
  3,019,077. That is no cost of the texts: written as `error.column = column` instead of `Object.defineProperty(error,
  "column", …)`, the base takes 2,883,339. It took the key for any key in the first round and gave up everything at once.
  Esprima has no fixed fields before and after, its module has the same bytes, and as an npm package it compiles in 23 s
  at both states.
- Two errors that the first version had and the tests pin: a function that stands in a clause of a `switch` which never runs
  can be called from another clause; `compile` on an instance of a class that extends RegExp.
- A review with fresh context found that an access with several names took the last one without a test (`named-keys.ts`):
  `p[k]` with `k` undefined read, or wrote, the field `x`. Now each name is tested and any other key is looked up; the
  tests compare 15 such programs with Node. Known before and after: `p[k]()` with `k` `"toString"` ends in the run-time
  abort where `p` is a struct.

A key that the program puts together, as in `C["define" + "Property"]`, is known now but still not spelled. The realm
holds the functions of `Object` by what the source spells, so the flow notes such a key (`madeKeys`) and counts the
object it is read off as one of those that an unspelled key reaches. `issue-10577-object-keys-flow.test.ts` pins it.

Compile times side by side, both steps together against PR 10639's head, in s: moment 73.1 and 74.7 (same module), uuid
67.7 and 68.4, react 67.3 and 69.1, qs 85.4 and 91.5. Every call of the seven packages that were compared answers
right. `check:speed`: Acorn takes the same time on both targets, the six Octane programs have the same code.

A review asked where the solution is narrower than it has to be. `replace` was the only method of strings that ran at
compile time, as three.js calls that one: now one rule covers the eleven that give the same text for the same texts.
`"CONSTRUCTOR".toLowerCase()` as a key, a gap that the tests of #9698 pinned, is known with it.
Still open from the design in #10757: what older issues know of a key (`textsOfKey`, `Contexts.keyOf`, the share "all" of
#9698) stands beside the exact texts and could be replaced by them.

The merge queue found that the compile ended on `/\z/u`: js2 knows the syntax and the Node that runs the compiler does
not. What a pattern finds is now asked only where that engine takes the pattern (`patternOf`).

## Follow-up to the edition check on #10710

Ask `patternOf` for the original pattern before compiling it for the search bound. Reuse that object for the match.
The js2 compiler still checks Unicode syntax and the analysis still limits the search to 100,000 steps. Map omitted
flags to the empty string once across all receivers. Cover both buffer boundaries in both Unicode modes and check
that supported patterns still give precise names.

- On Node 24.24.0, all 142 tests of #10885 and #10577 pass, including the choice of omitted and explicit flags.
- An independent standalone IR run on test262 `3bdf15a6e2` passed all 10 buffer boundary tests. The four that
  failed in queue run 53183446349 also pass in isolation.
- `scripts/hooks/quality-ratchets.sh origin/main --all` passed. The change takes `patterns.ts` from 84 to 78 code
  lines. The middle layer now needs 275 lines, down from 281.
