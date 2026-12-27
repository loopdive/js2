---
id: 10163
title: "A source text that contains \"__proto__\" takes the layouts of all objects away"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: critical
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: object properties
goal: performance
related: [9943, 7682]
---

# #10163 — `"__proto__"` inside a text

## Problem

Acorn in one bundle with the text that it parses, its own source, takes twice as long on WasmGC since #9943. 250 parses,
Node 25.9, 2026-12-27:

| main | seconds |
| --- | --- |
| 657f54b499, before #9943 | 7.1 |
| 1c803f1faf, with #9943 | 14.8 to 15.3 |
| 1c803f1faf, the rule below switched off | 7.1 |

Since #9943 a text constant with `"__proto__"` in quotes counts as a source of the key `__proto__`, because
`JSON.parse` can make such a property. Then each key that the program does not spell can change a prototype. The source of
Acorn holds that text in a comparison, and no object keeps a proven layout. The speed check of the merge queue hands the
text in from outside, and does not see it.

## Implementation Plan

- `object-flow/keys.ts`: `prototypeKeyIn` tells the text `__proto__` from one that holds it in quotes.
- `object-flow/program-flow.ts`: `usePrototypeKey` takes where the key can come from. The second kind of text gives it only
  together with a call of `JSON.parse`, whichever the analysis meets first.
- The row of `JSON.parse` in `built-ins/objects-and-functions.ts` reports the call, and so does a call of any function
  that the analysis does not know, as in `globalThis.JSON.parse(text)`.

Not covered: code that cuts the key out of a longer text itself, as `'"__proto__"'.slice(1, -1)`. #9943 covered it by
accident where the quotes stand in the text, and does not cover `"a,__proto__".split(",")` or a text from outside. A
bundle that parses JSON and holds such a source text stays slow.

Correct when all rows of #9943 hold and the unusual ways to `JSON.parse` count. Clean when the rule stands in one method.

## Result

7.1 to 7.2 seconds on main a1cd73b90f with this change. `tests/issue-9943-functions-that-never-run.test.ts` has a row for a text that
nothing parses, which fails without the change, and six for ways to `JSON.parse`.
