---
id: 11062
title: "TypeScript's import x = require(\"y\") loads the module"
status: done
assignee: ttraenkler/claude
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bug
area: host-interop
language_feature: modules
goal: npm-library-support
sprint: 79
related: [11027, 11034, 11046]
---

# TypeScript's `import x = require("y")` loads the module

Twenty of postcss's own tests fail with "postcss is not defined": their files say
`import postcss = require("../lib/postcss.js")`. js2 linked no module for it and gave no error either, so the first use
of the name threw. (Own tests of postcss 8.5.35 on main 63407a755 with pull requests 10797 and 10819, 2027-01-02:
654 of 678.)

## Implementation Plan

TypeScript compiles the statement to `const x = require("y")`. js2 already turns that constant into an import
(`src/cjs-rewrite.ts`), so the statement takes the same way there. One text for both: `defaultImport`.

That import was wrong for an ES module: `require` gives its namespace, but the import gave its default export, or
nothing. This held for `const x = require("./es")` in any ES module or TypeScript file before. The module graph knows
what the file is, so it now gives such a `require` a module whose default is the namespace (`requiredEsModule`). It
shares the import with the loader that a CommonJS file uses for the same case (`importOfRequired`).

Acceptance: of CommonJS files and ES modules, the statement gives what `require` gives; with `type` it stays erased;
`export import x = require("y")` exports it.

## Limits

- `import x = Namespace.member` is no import, and stays as it was.
- Where a file also has `import … from` of the same name of the same ES module, both get the import's answer.

## Result

Test: `tests/issue-11062-import-equals-require.test.ts`.
