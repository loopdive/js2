---
id: 9361
title: "A type in a JSDoc comment of a TypeScript file is no type"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: critical
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: ir
language_feature: type-annotations
es_edition: multi
goal: ir-full-coverage
sprint: current
related: [9018, 7354, 9117]
assignee: "ttraenkler/claude-octane"
---

# A type in a JSDoc comment of a TypeScript file is no type

## Problem

```ts
/** @type {number} */ var v = "s"; console.log(v + 1);
```

As a `.js` file this prints `s1`. As a `.ts` file it is refused: "module binding 'v' initializer is string but its global
is f64". Before #9018 it compiled.

Since #9018 a `.ts` file is parsed a second time, loses its annotations and is marked as JavaScript. In JavaScript the
checker takes the types of JSDoc comments for declarations. The Prepared path asks for a parse without them
(`jsDocIsComment`, #7354), which `createProgram` hands to the first parse. The second parse did not pass it on. So types
that nobody proved decide what the program computes.

On the branch of #9117 (`d583cd8f54`) Octane's splay ends with `unreachable`: four functions with
`@return {SplayTree.Node}` have no body.

## Implementation Plan

`analyzeMultiSource` passes the same `jsDocParsingMode` to the second parse. One constant holds the mode for both.

Acceptance: each program with a wrong type in a comment answers what node answers, as `.ts` as well as `.js`. Quality: no
second place decides how a file is parsed.

## Result

- The program above and wrong `@param`, `@return`, `@type` and `@typedef` types answer as node, as `.ts` and as `.js`.
- Octane's splay runs again on `d583cd8f54` with this change; it had 4 functions without a body, now none.

## Does #9018 make Octane slower?

It was measured as slower once (richards 139 to 193 µs per run). Alternating runs do not show it. CPU time in µs, minimum
of 48 to 144 samples at load 12 to 15, 2026-12-25, on `d583cd8f54` without the timer library:

| program | types erased (#9018) | types kept |
| --- | --: | --: |
| richards | 135 | 134 |
| deltablue | 1003 | 975 |
| raytrace | 1460 | 1499 |

The machine code differs by 126 to 129 bytes: the entries for the host and the call that stores a function's text. The
module grows by 38 to 66 kB because a `.ts` function now has the text that `toString` answers, as in JavaScript: before,
a conversion of such a function to a string ended the program. A program that converts no value of unknown kind to a
string keeps no text (#8853). As `.js` richards is as large (243188 against 234548 bytes), so the harness stays as it is.
