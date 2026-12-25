---
id: 9350
title: "npm packages on the IR path: CommonJS loading, code beside type declarations, and three compile stops"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: npm-library-support
sprint: current
related: [8815, 9177, 9034, 3958, 3982]
---

# #9350 — npm packages on the IR path

## Problem

The website's npm page runs the packages' own test suites. Measured on 2026-12-25 with the suites of redux, hono, axios
and jsdom on the IR path (main 93452ab2b with the open fixes of the other npm threads), these causes stopped whole test
files:

1. `compileProject` rewrote every `require` to an `import`, also on the IR path. The loader graph of #8815 had no caller
   but a script. A package with `module.exports = { a: require("./a") }` stopped with "direct call to require has no
   exact AST-site plan" or "identifier … is not in scope" (`asynckit`, `call-bind-apply-helpers`, through axios).
2. `require("./isNaN")` and `require("get-proto/Object.getPrototypeOf")` resolved to the declaration file beside the
   code: the first because only specifiers with an extension looked for the code, the second because `.getPrototypeOf`
   passed for an extension. The program then held a module of types ("module binding x has no exact typed storage").
3. The value bridge gave declaration files its startup statement.
4. An arrow function handed to a rest parameter had no conversion to a dynamic value (redux's `compose`).
5. `let own = a === b`, changed by an inner function, crashed the compiler ("native ref cells: new value differs from
   its exact cell inner type"): the run-time tests of two dynamic values answered a plain `i32`, the variable's cell
   holds a Boolean. So did `typeof x === "string"`, `x === undefined` and `Boolean(x)`.
6. `const m = "cloudflare:workers"; await import(m)` counted as a computed name, which may name any module of the
   program, so every export needed a home (hono's `helper/dev`).

## Implementation Plan

- `src/project-resolution.ts` (new, taken out of `src/index.ts`): the project graph of either path; the IR path asks
  `resolveCjsLoaderGraph`, except with `resolve.consumerDrivenBarrels`, which only `resolveAllImports` applies.
- `src/resolve/cjs-loader-graph.ts`: a `require` in an ES module or a TypeScript file goes through the existing
  `rewriteCjsRequire`; a CommonJS entry of a project stays the module whose exports the program has. A JSON file is a
  loader of its own (`jsonLoader`), whose value a TypeScript importer can read.
- `src/resolve.ts`: one rule for relative specifiers, the code beside the declaration file; a subpath with a dot is
  probed like any other.
- `src/ir-option/javascript-program.ts`: no startup statement for a declaration file.
- `src/ir/from-ast.ts` `lowerCarrierOperand`: the existing `carrierOperand` of the function objects, which boxes a
  function too.
- `src/ir/core/intrinsics.ts`: the tests `js.value.is_*`, `js.value.strict_eq`, `js.value.to_boolean` and
  `js.extern.is_undefined` answer a branded Boolean. `number-parts.ts` and `split-numbers.ts` take an
  intrinsic's result type from its definition.
- `src/ir/modules/dynamic-imports.ts`: a constant that names no file (a package or a host module) is what it
  spells. One that names a file still counts as computed: the graph has no edge for it.

Acceptance criteria: each cause has a test that fails before; one place decides about code beside declarations; no
result type of an intrinsic is written at a call site of `number-parts.ts`; `src/index.ts` does not grow.

## Result

All six are fixed. redux: `createStore` 42 of 42 (24 before), `combineReducers` 16 of 16 (0), `bindActionCreators` 7 of 7
(4), `compose` 6 of 6 (3), measured on 2026-12-25 with `process.env.NODE_ENV` defined as a bundler does.

Tests: `tests/issue-9350-packages-on-the-ir-path.test.ts`.
