---
id: 11094
title: "createRequire for another place stops a module before it is set up"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bug
area: resolve
goal: npm-library-support
sprint: Backlog
related: [9551, 11039, 11059]
---

# #11094 — only the use of a `require` for another place ends the program

## Problem

```js
import { createRequire } from "node:module";
const load = createRequire("file:///another/place.js"); // ended the program here
```

`createRequire(import.meta.url)` is linked when the program is compiled (#9551); any other call of `createRequire` ended
the program, in a file without a call of the first kind even with "direct call has no exact AST-site plan". Bundlers
write the address of each source file into such calls, mostly for a `require` that the program rarely needs.
`@openai/codex-sdk` 0.180.0 makes one while `exec.ts` is set up: 15 of the 23 tests that run in Node failed with "Value is not a
constructor" (2027-01-02, `tests/dogfood/own-tests/run.mjs --package @openai/codex-sdk`).

## Implementation Plan

- The rule that #11059 states for the members of a created `require` holds for the function itself: making it ends no
  program, calling it does. `src/cjs-module-loader.ts`, `Aborts`: what stands for `createRequire` answers a function
  whose call, and whose `resolve`, end the program by name.
- `src/cjs-created-require.ts`: every use of `createRequire` gets that function, in a file without a call for its own place
  too.
- `src/resolve/cjs-loader-graph.ts`: a file that makes no `require` of its own place keeps the one that bundlers give it.

### Acceptance criteria

- The program runs up to the use and the use names what js2 lacks, in a file with and without `createRequire(import.meta.url)`.
- A file that only imports `createRequire` is left as it is.

## Result

Test: `tests/issue-11094-require-of-another-place.test.ts`.

Not part of this: loading from such a place, Node's own modules included; Node's error for an argument that names no
place; `cache` and other members of such a `require`, which are undefined (#9551); the `createRequire` of `require("module")` in a CommonJS file (#10762), which still throws when it is called.
