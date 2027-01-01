---
id: 10803
title: "A command that awaits at its top level and exports an async function does nothing"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
task_type: bug
area: codegen
language_feature: top-level-await
goal: node-compatibility
sprint: current
related: []
---

# A command that awaits at its top level and exports an async function does nothing

```js
export async function one() { return 1; }
console.log("before");
console.log(await one());
```

compiled with `--target wasi` printed nothing and ended with code 0.

## Cause

js2 cannot hand out an async function, so the entry file that stands before the program (`src/value-bridge-handles.ts`) had
nothing to name and said `import {  } from "./__js2b_values.js"`. TypeScript drops an import without names. A program
without top-level await still ran, as its files start one after the other. With one, the start follows the imports, and none
led to the program.

## Implementation Plan

- `BridgeSources.finish` writes `import "./__js2b_values.js"` where it has no names. Other entry files keep their text.
- Acceptance: the program above prints in `tests/issue-10803-command-await-export.test.ts` what Node prints; the entry file
  of a program with functions for the host is the same as before.

## Result

Both cases of the test print what Node prints. Before the change both printed nothing.
