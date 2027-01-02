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
nothing. This held for `const x = require("./es")` in any ES module or TypeScript file before. So every import that
comes of a `require` has a specifier of its own in the graph, one for its members (`cjs:required:…`) and one for the
whole (`cjs:whole:…`). Such a specifier always resolves as a `require`, whatever else the file imports of that module,
and the default of the whole is the namespace, made by the same code that serves the `require` of a CommonJS file
(`addModuleOfRequired`). This replaces two rules: the set of names that only a `require` wrote, and the second edit of
the text for names that an `import()` has too (issue 11038).

A file that is an ES module here can still write its `module.exports`: a `.js` file of a package with
`"type": "module"`, and TypeScript's `export = value`, the other half of the statement, which js2 linked nowhere before.
The rewrite makes that value the default, and `require` then gives the default itself. An error names a module as the
program does, without the prefix (`src/shared/contracts/required-specifier.ts` has both directions).

The rewrite wrote "import the default" in five places; they share `defaultImport` now.

Acceptance: of CommonJS files, ES modules and packages with a file for each, the statement gives what `require` gives;
beside it `import … from`, `import type` and `import()` of the same module keep their own answers; a name that only
types use loads nothing, as in TypeScript; of a file with `export = value` it gives the value; `export import x = require("y")` exports it.

`export = T` and `export default T` of a name that is only a type export nothing at run time. The rule for it was there
(`erasedModuleSyntax`), but js2's own name lookup found no type at that place, so the program read a variable `T` and
ended. `symbolAt` in `src/checker/binder-names.ts` now finds it.

## Limits

- A file with both `exports.a = 1` and `export = value`, which TypeScript has no meaning for, still fails.
- `import x = Namespace.member` is no import, and stays as it was.
- A file that also calls `createRequire` gets no rewrite, so the statement still links nothing there.
- `src/reach/link-package.ts` has a rewrite of its own for the reports on packages. It asks only which module is
  named, and stays.

## Result

postcss's `test/postcss.test.ts` passes 15 of 15 (2027-01-02, this change merged with pull request 10797); before, 15
of its tests failed.

Test: `tests/issue-11062-import-equals-require.test.ts`.
