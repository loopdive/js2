---
id: 9612
title: "eslint, jsdom and stylelint get past their first compile error"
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

# #9612: eslint, jsdom and stylelint get past their first compile error

## Problem

Compiled on the IR path on 2026-12-25 (main 42e7ee0bfd, `ir: true`, `hostBridge: "off"`):

- **eslint**: "import(fileURL.href) reads an export with no Prepared home". An `import()` of a computed name may load any
  module of the program. The compiler's own entry, which it writes for the exports of the host, counted as one.
- **jsdom**: the compiler threw "Expected generated/js-globals.json === ./generated/js-globals.json". The search for
  imports of Node's modules parsed a JSON file, which holds a module's text by then, as JSON.
- **stylelint**: "import.meta.url: a compiled module has no file". css-tree reads three JSON files with
  `const require = createRequire(import.meta.url)`, and stylelint imports a package whose main file is JSON: "is
  requested as json, and the program holds or requests it under another type".
- **jsdom**, next: "import of toughCookie resolves to no binding". A CommonJS entry is compiled as an ES module, and its
  `require` of a package with two forms resolved to the ES module, which has no default export.

## Implementation Plan

- `src/ir/modules/dynamic-imports.ts`: files of the value bridge cannot be named by an `import()`.
- `src/node-library/module-files.ts`: a JSON file imports nothing.
- `src/resolve/created-require.ts`, called by `cjs-loader-graph.ts`: each `require` of a JSON file becomes a default
  import. Where such a `require` loads anything else, the module stays as it is and is refused as before: a script may
  have effects, and an import would run it earlier.
- `cjs-loader-graph.ts`: an import that stands for a `require` of a package resolves as one, the file's own
  imports as imports. The name of the module that an import of
  a CommonJS or JSON file reaches has one home, `commonJsImport`, which `module-export-resolution.ts` recognises.
- Code quality: one file for the rewrite, no second list of the bridge's files (`isValueBridgeFile`).
- Acceptance: `tests/issue-9612.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

None of the three compiles completely yet; the errors above are gone. What stops them now (4 cores, 2026-12-26):

- **eslint** passes all checks and then takes more than 850 seconds.
- **jsdom** passes all checks and runs out of memory after 630 seconds with 6.5 GB.
- **stylelint** reads its own `package.json` at run time with `readFileSync(new URL(…, import.meta.url))`. That needs
  `node:fs` (PR 9382).
