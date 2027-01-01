---
id: 10887
title: "The global navigator of Node"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9529, 10856, 10867]
# One more file of Node's in the generated library.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# The global navigator of Node

Node has had `navigator` and `Navigator` since version 21. A command that read `navigator.userAgent` or
`navigator.hardwareConcurrency` ended with `ReferenceError`.

## Implementation Plan

Node's own `lib/internal/navigator.js` joins the program, as `performance` does (issue 10856). It is no module that a
program can import, so the build of the library takes it beside `SHIPPED_MODULES`.

| Place | What |
| --- | --- |
| `src/node-library/node-navigator.ts` | Whether a program needs it, with the tests that `performance` and the streams use. |
| `scripts/build-node-library.mts` | One list of what programs load, for the modules and this file. |
| `scripts/node-lib/runtime/bindings/config.js` | `getDefaultLocale` answers that none is set, so the language is `en-US`. |

Acceptance: the same program answers the same in Node 24, Node 25 and js2; a program that only looks for a browser
(`navigator.product`) and one that asks for WebGPU (`navigator.gpu`, js2's own) stay as they are.

## Result

`tests/issue-10887-node-navigator-global.test.ts`. A program that prints four members has 1,722 KB (quick build, without
wasm-opt) and takes 13 s to compile.

Left out: `navigator.locks` needs a part of Node in C++ that js2 lacks, and throws an error that says so. A program that
only asks `typeof navigator` still sees none.
