---
id: 11069
title: "A CommonJS module made from a text with Node's Module cannot be loaded"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bug
area: resolver
goal: npm-library-support
sprint: Backlog
related: [10218, 11039, 11065]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #11069 — `new Module(name, parent)._compile(text, name)`

## Problem

```js
const Module = require("module");
const made = new Module(name, module.parent);
made._compile('module.exports = require("ajv/dist/runtime/equal")', name); // missing("new Module() of node:module")
```

Packages that write code load it this way. Most of ajv's tests run its standalone code through `require-from-string`: of the
4,764 counted tests of `spec/json-schema` none passed (2027-01-02, `tests/dogfood/own-tests/run.mjs --package ajv --only
spec/json-schema`).

## Implementation Plan

- `scripts/node-lib/runtime/bindings/modules/texts.js`: Node's constructor `Module`, `_nodeModulePaths` and `require`. Only a
  program that names `_compile` gets it; for others `new Module()` stays the error that names it.
- New `src/resolve/module-texts.ts`: the program's module that adds `_compile` and `_load`. The text runs as a `Function` text
  does (#10218). It lies in the program, not in Node's library, whose files hold no texts for run time.
- What such a text may require must be in the program. A text that names a package or a module of Node in a string literal,
  as `require("x")`, brings it in. This holds for every package that writes code: the literal is where its generator gets
  the name.
- `module.parent` in a required file: a module with a list `children`. Its other members stop the program by name, as the
  whole did before.

### Acceptance criteria

- A text sees `exports`, `require`, `module`, `__filename`, `__dirname` and `this` as in Node, and the program's own copy of a
  package that it requires.
- A program without `_compile` is unchanged.
- No package is named in the compiler. Packages for texts are linked as the other late ones (`linkLater`).

## Result

Test: `tests/issue-11069-module-from-text.test.ts`.

Limits, each an error that the program can catch or a stop that names it:

- A text that requires a name which no string literal of the program requires gets an error.
- A relative name in a text is not linked. It would mean another file in the place that the text gets.
- A name has one meaning in all texts: that of the first file whose literal has it.
- `module.parent` of a file that both an `import` and a `require` load is still not known.
- `children` holds the modules that the program makes, not the files that the compiler linked: those have no `Module`.
