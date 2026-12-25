---
id: 9180
title: "Prepared path: `for` heads with a name `let` or a nested `in`, and labelled functions of a sloppy Script"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [6836, 6651, 7354, 9101]
---

# #9180 — Script syntax TypeScript misreads

## Problem

Five ES2015 files failed on the Prepared path (census of main 0a98d10124, 2026-12-25) because TypeScript misreads valid
Script code:

- `for (let; ;)`, `for (let = 3; ;)` and `for (let in o)`, where `let` is a name (`statements/for/head-lhs-let.js`,
  `statements/for-in/head-lhs-let.js`, `identifier-let-allowed-as-lefthandside-expression-not-strict.js`).
- `for ([x = 'x' in {}] of …)` (`statements/for-of/dstr/array-elem-init-in.js`).
- `label: function f() {}` at the top level (Annex B.3.1), which the IR refuses as a body statement
  (`annexB/language/statements/labeled/function-declaration.js`).

The ordinary compiler rewrites the first and the fourth before it parses (`for-head-parser-compat.ts`, #6836). The
Prepared path masked HTML-like comments only.

## Implementation Plan

- `src/compiler/readable-script.ts`: the one place that makes a JavaScript Script readable for the Prepared path. It
  runs the comment mask, the `for` head rewrite and the label mask, and answers the map back to the source.
- `for-head-parser-compat.ts` gets the for-in target (`(let)`) beside the plain head, and `keepsFunctionTexts`: a head
  inside a function or class stays as it is, because `toString` would show the inserted text.
- `src/compiler/function-labels.ts` puts spaces over the labels of the Script's own functions. No code can jump to such
  a label. A strict Script, a repeated label and a generator or async function keep their early errors.
- The rewrite moves columns, so the entry file answers `getLineAndCharacterOfPosition` through the map
  (`keepSourcePlaces`).
- Duplicates removed: the file's own "use strict" walk, and the two walks of `is-strict-function.ts`, which are one
  now. The shared walk missed a strict arrow function, accessor or constructor around a function, and took a template
  for a directive.
- Quality criterion: one concern per module, and no new branch in `present`.

## Result

- 109 files with such syntax, HTML-like comments, hashbangs or labels: the five files pass, none is lost.
- Still refused: `for (let.x in o)`; such a head inside a function (needs the original text beside the rewritten one, as PR 9003's
  `written-over-source.ts` keeps it), and a labelled function inside a function or block.
