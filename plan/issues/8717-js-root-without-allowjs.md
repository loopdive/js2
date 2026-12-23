---
id: 8717
title: "The Prepared path crashes on a .js file without allowJs instead of refusing the program"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: checker
goal: ir-full-coverage
sprint: current
related: [8505, 8573, 8716]
assignee: "ttraenkler/session-o"
---

# A .js file without allowJs

`compileMulti` of the test262 Prepared entry, target `standalone`, with a valid `./entry.ts` and any `./other.js`, throws
`Cannot read properties of undefined (reading 'flags')` on main ceaea116b2 unless `allowJs` is set. Since issue 8573
`analyzeMultiSource` calls `bindRequireResultsAsVariables(program.getSourceFile(name)!)` for every root name, and TypeScript
makes no source file for a `.js` root without `allowJs`. The programs of PR 8512 (issue 8505) hit it.

## Implementation Plan

- `src/checker/index.ts`: go through `program.getSourceFiles()` instead of the root names. That needs no guard and no `!`.
  Every file with source text is a root, so the set differs only by TypeScript's own `.d.ts` files, which the function skips.
- The program then reaches the refusal that exists, "frontend did not retain the complete supplied name/text graph"
  (`src/test262/test262-prepared-entry.ts`), whether or not a module imports the file.
- Only the Prepared entry sets `requireIsOrdinary`, so the ordinary front door never ran this code.

**Acceptance:** the program is refused by name for an unused, a broken and an imported `.js` file; with `allowJs` the import
works; no other change.

## Result

`tests/issue-8717-js-root-without-allowjs.test.ts`, 4 tests. The 22 tests of `issue-7380-prepared-production-setting` pass with
the programs of PR 8512; before, one failed.

## Found on the way, not changed

- **Ordinary front door, wrong answer:** the same import without `allowJs` compiles there, and `value()` gives 0, not 7. A
  side-effect import of such a file is dropped without a message.
- **Both front doors:** `import "./nope.js"` of a file that does not exist compiles without a message; node throws.
- **Prepared path with `allowJs`:** an unused `.js` file with a syntax error (`const = ;`) ends in an internal error,
  `Cannot read properties of undefined (reading 'kind')`, not in a syntax error.
