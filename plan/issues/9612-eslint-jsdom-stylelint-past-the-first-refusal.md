---
id: 9612
title: "eslint and jsdom get past their first compile errors"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8815, 8894, 9596]
---

# #9612: eslint and jsdom get past their first compile errors

## Problem

Compiled on the IR path on 2026-12-25 (main 42e7ee0bfd, `ir: true`, `hostBridge: "off"`):

- **eslint**: "import(fileURL.href) reads an export with no Prepared home". An `import()` of a computed name may load any
  module of the program. The compiler's own entry, which it writes for the exports of the host, counted as one.
- **jsdom**: the compiler threw "Expected generated/js-globals.json === ./generated/js-globals.json". The search for
  imports of Node's modules parsed a JSON file, which holds a module's text by then, as JSON.
- **jsdom**, next: "import of toughCookie resolves to no binding". A CommonJS entry is compiled as an ES module, and its
  `require` of a package with two forms resolved to the ES module, which has no default export.

stylelint had two more errors of this kind (`createRequire`, a package whose main file is JSON). #9551 and #9389 fixed
both on main meanwhile, so this issue leaves them out.

## Implementation Plan

- `src/ir/modules/dynamic-imports.ts`: files of the value bridge cannot be named by an `import()`.
- `src/node-library/module-files.ts`: a JSON file imports nothing.
- `cjs-loader-graph.ts`: an import that stands for a `require` of a package resolves as one, the file's own imports as
  imports. Before, one `require` in a file changed how all its imports resolve.
- Code quality: no second list of the bridge's files (`isValueBridgeFile`).
- Acceptance: `tests/issue-9612.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

None of them compiles completely yet; the errors above are gone. What stops them now (4 cores, 2026-12-26):

- **eslint** passes all checks and then takes more than 850 seconds.
- **jsdom** passes all checks and runs out of memory after 630 seconds with 6.5 GB.
- **stylelint** reads its own `package.json` at run time with `readFileSync(new URL(…, import.meta.url))`. That needs
  `node:fs` (PR 9382).
