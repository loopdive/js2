---
id: 11106
title: "A file that a program imports only for its types is compiled, and runs"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bug
area: modules
goal: npm-library-support
sprint: Backlog
related: [8828, 8980, 9018, 9089, 10129, 11039]
layer-budget-allow-middle:
  count: 7
  reason: "2027-01-02: computedModules is taken out of namedModules, so that the files a computed import() may load are decided in one place for both users. It adds its signature; the code is the same."
---

# #11106 — files that only types need are not part of the JavaScript program

## Problem

`import type { B } from "./b.ts"` brought `b.ts` into the program, with all that it imports. #8828 already decides which
statements request a module. The evaluation order then put the files that no request reaches at the end, so their
top-level code ran after the entry. In Node they do not run.

It also made small programs large. Measured 2027-01-02 on 767dce9ec with `@anthropic-ai/sdk` 1.25.0: its query-string
module needs 8 files, and js2 compiled 411, the whole SDK. Two small test files of it took 8 GB.

## Implementation Plan

- New `src/ir-option/type-files.ts`: the files that are named for types, or by such a file, and that nothing that is
  loaded names otherwise. `javaScriptProgram` leaves them out, at the place where the types go.
- The type analysis, its errors and the questions about declarations keep the whole program.
- What may load a file without an import keeps it: any text that is one of a file's specifiers (a `require` by another
  name), and an `import()` with a computed specifier, by the rule of `dynamic-imports.ts` (`computedModules`, split out).
- Reuse: `programResolver`, split out of `moduleGraph`, and `evaluationOrder` for the walk.

### Acceptance criteria

- A file imported only for types does not run and is not in the module; one that is also loaded runs in Node's order.
- No second rule for what requests a module, and no second resolver.

## Result

Test: `tests/issue-11106-type-files.test.ts`. The query-string module of the SDK compiles with 10 files: its own 8 and
two for Node's `console`. Before, the program was refused for a file it does not need. A program without an import for
types is the same as before.

Left: Node's modules are joined for all files, also for those that are left out here. A `.ts` file that a JavaScript
file names only in a JSDoc comment, and `import type t = require("./t")`, still run.
