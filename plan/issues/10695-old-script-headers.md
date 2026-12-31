---
id: 10695
title: "json5 and Octane's Box2D stop at their first lines: the header of old scripts"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8573, 8679, 9132, 9575, 9730]
---

# #10695 — json5 and Box2D stop at their first lines

## Problem

Run as scripts with `js2 file.js` (main 556b8f00c2, 2026-12-31), json5's `dist/index.js` and Octane's `base.js` with `box2d.js`
end with `unreachable`, in a default build too.

## Causes

1. **json5, header.** `typeof module !== 'undefined' ? module.exports = make() : …` in a function. TypeScript's binder makes
   `module.exports = value` in a JavaScript file an export of the file and gives the name `module` the symbol of that export. The
   name then had a declaration, was no unbound global, and the whole function became an abort. A program's own
   `var module = {}` got the wrong symbol too.
2. **json5, core-js.** `var _global = commonjs(function (module) { module.exports = … Function('return this')(); })`. The scan
   that finds the global object (#9132) followed function declarations that return it, not function expressions that return it
   or store it in a member. The built-ins read off `_global` were not stored: `unmodelled:%GlobalObject%`.
3. **Box2D.** `var performance = performance || {}`, in `base.js`. A `var` of a script keeps the property that the global object
   has under its name (§16.1.7). The object flow took it for undefined, proved that the name holds the `{}`, and the code
   cast the realm's `performance` to the layout of that object.

## Implementation Plan

- `src/checker/ordinary-require.ts` already takes the JavaScript mark off what the binder reads as an import by `require`
  (#8573). The same walk takes it off every call `require("id")` and off the nodes that spell `exports` and
  `module.exports`, so none of them makes a script a CommonJS module.
- `globalObjectTest` in `src/ir/realm/global-names-by-key.ts` keeps the function expressions that may answer the object beside
  the named functions. A call of one, or with one as an argument, may be the object. The set decides which built-ins are
  stored, not what a read answers.
- `Names` in `src/ir/analysis/object-flow/names.ts` has one place that says what a `var` holds before its first store.

Acceptance: both programs run and print what Node prints; the forms above have tests; the programs measured below keep their bytes.

Quality: each cause is fixed in the module that owns it, without a new module and without a second walk.

## Result

2026-12-31, quick builds: json5's file starts, and 4,000 rounds of `parse` and `stringify` print what Node prints. Box2D runs its
benchmark 20 times to the end.

Bytes of DeltaBlue, Earley-Boyer, RayTrace and three small programs (`Intl`, `URL`, object literals): unchanged. json5 grows
from 1,096,091 to 1,102,886 bytes, by the built-ins it reads.

The npm corpus' guard (12 packages): nothing lost, no new wrong answers.

Still wrong, as before:

- `var JSON = JSON || {}`, and the same for `console` and `Map`: refused, or the right side is taken where the program gives it
  members (`JSON || { parse: 1 }`). These names have a home of their own (`scriptVarOfRealmGlobal`), other than `performance`.
- `var e = exports; e.d = 9` at the top of a script that assigns `exports` without declaring it: refused.
- `module.exports = globalThis; var g = module.exports` in one scope, and esbuild's `__commonJS({ "file"(exports, module) {} })`,
  are not followed to the global object.
- Such an abort says "unreachable" and not which form is unsupported.
