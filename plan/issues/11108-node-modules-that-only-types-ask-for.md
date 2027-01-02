---
id: 11108
title: "A Node module that only a file imports of which the program takes types is compiled"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: bug
area: modules
goal: npm-library-support
sprint: current
depends_on: [11106]
related: [8828, 9227, 11106, 11110]
assignee: "ttraenkler/claude-own-tests"
---

# A Node module that only a file imports of which the program takes types is compiled

## Problem

```ts
// main.ts
import type { Shape } from "./shape";
import { join } from "node:path";
// shape.ts
import { inspect } from "node:util";
```

#11106 leaves `shape.ts` out of the program. `node:util` stays: js2 joins Node's library before the type analysis, with
what all files import, and one library file holds the parts for all of them.

Measured 2027-01-02, quick build, platform `node`: the example has 2.9 MB. The query-string module of
`@anthropic-ai/sdk` 1.25.0, which needs 8 files and no module of Node, has 27.6 MB after 244 s, because the SDK's other
files import 12 modules.

## Implementation Plan

- `src/node-library/module-files.ts`: `joinNodeModules` asks which files the program takes only types from. An import
  or a global of Node in such a file counts as `import type`, which #9227 already gives a module without the library. The file keeps its import, as
  the type analysis still reads it.
- General rule: "which files does the program load" has one implementation, `typeFiles` of #11106. It moves to
  `src/checker/`, where both of its callers can reach it, and gets what a statement requests as an argument.
- `src/shared/module-requests.ts`: that answer without a checker, which does not exist yet at this point.
  `moduleRequestsBySyntax` shares the walk over statements with `moduleRequests`. Where syntax cannot tell, it says that the
  module is requested, so the library can only be too large.
- `evaluationOrder` moves to `src/shared/`, as `src/checker/` must not import more of `src/ir/`.
- Quality: no second walk over the graph and no second copy of the rules for statements.

## Acceptance criteria

- [x] The example has no code of `node:util`, and answers right: `tests/issue-11108-node-modules-that-run.test.ts`.
- [x] Such a file can read `Buffer`, `process` and `global` as before (same file).
- [x] A file that an import, an export, `import()`, a computed `import()` or a `require` may load keeps its modules.
- [x] `moduleRequestsBySyntax` never says "only types" where `moduleRequests` says "requested" (same file).
- [x] The layers of the compiler do not grow.

## Result

| | before | after |
| --- | --- | --- |
| example, MB | 2.9 | 1.4 |
| SDK's query-string module, MB | 27.6 | 1.2 |
| SDK's query-string module, s | 244 | 20 |

The last two need #11110, too: without it the small module is invalid.
