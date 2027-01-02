---
id: 11060
title: "A TypeScript file without import or export is CommonJS, as in Node"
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
related: [11027, 11039]
---

# #11060 — A TypeScript file without import or export is CommonJS, as in Node

## Problem

```ts
// a.ts
exports.n = 41;
// b.ts
console.log(require("./a.ts").n);
```

An ES module that imports `b.ts` stops with `ReferenceError: require is not defined`. Node runs both files as CommonJS:
for it a `.ts` file is what a `.js` file with the same text is. js2 took every TypeScript file for an ES module.

Measured 2027-01-02 with the own tests of `ajv` (#11039): 7,279 of 7,339 fail for this reason. Its test run compiles
the files to CommonJS.

## Implementation Plan

- `isCommonJs` in `src/resolve/cjs-loader-graph.ts` is the one rule for which files are CommonJS. TypeScript files no
  longer have a line of their own there, with two exceptions. A file with `import` or `export` stays an ES module
  whatever its name, because TypeScript writes those in CommonJS packages too. A file that uses none of the names of
  Node's wrapper (`require`, `module`, `__dirname`, …) stays a script, because its types belong to the whole program.
- `needsWrapper` in `src/cjs-wrapper-names.ts` answers the last question with the scopes that the other wrapper names
  use.
- What only tells TypeScript of a name is no use and no binding of it. `isWrapperName` leaves out type positions (and the
  keys of patterns), and `withoutWrapperDeclarations` blanks `declare const module: …` and its like in a CommonJS file.
  The signature of an overload is no function of the file.
- `require("" + "..")`, in `ajv`'s tests, is the call of a known module: the argument goes through `constantStringValue`,
  which `import()` and `eval` already use. The rewrite of an entry's requires
  takes it too, or the modules would run in another order.

### Acceptance criteria

- A program of TypeScript and JavaScript files prints what it prints in Node.
- No second rule for what CommonJS is. Byte-identical output for programs without such files.

## Result

Test: `tests/issue-11060-commonjs-in-typescript-files.test.ts`.
