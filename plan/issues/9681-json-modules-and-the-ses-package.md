---
id: 9681
title: "A JSON file that contains the letters ses stops the compile"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: npm-library-support
related: [9315, 9612]
---

# #9681: A JSON file that contains the letters ses stops the compile

## Problem

`const d = require("./d/data.json")` with `{"a": "uses this"}` in the file: the compiler ends with TypeScript's "Debug
Failure. Expected d/data.json === ./d/data.json" (main 4bc47fab16). eslint's `conf/replacements.json` is such a file.

`provideSes` (#9315) looks in every file of the program for an import of the package `ses`. It parses each file whose text
contains these three letters, a JSON module too. The text of a JSON module is a JavaScript one by then, and TypeScript
parses it as JSON because of its name.

## Implementation Plan

- `src/ir-option/ses-package.ts`: do not parse a JSON module (`isJsonFileModule`, which exists), and parse another file
  only where the package's name stands in quotes. Words like "uses" or "classes" had nearly every file parsed once more.
- Code quality: one condition in the place that decided this before.
- Acceptance: `tests/issue-9681.test.ts`; the tests of #9315 pass.

## Result

The program of the test compiles and answers as in Node, also where the JSON file contains `"ses"` itself.
