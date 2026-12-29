---
id: 10307
title: "A missing `require` is looked up when a script runs"
status: done
completed: 2026-12-28
created: 2026-12-28
priority: high
feasibility: easy
goal: npm-library-support
related: [10105, 8573]
---

## Problem

A bundler puts a stand-in for `require` in front of a package it could not include:

```js
var __require = ((x) => typeof require !== "undefined" ? require : new Proxy(x, …))(function (x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
```

In a plain script js2 replaced this code by an error, `identifier "require" is not in scope`, so a bundle of the
package `ws` stopped at its first line, on every target. #10105 repaired the same for ES modules, and left scripts out.

## Implementation Plan

- `hasBinding` in `src/ir/realm/builtin-global-binding.ts`: the symbol without a declaration that TypeScript invents for
  `require` is no binding inside a function of a script either, nor under `typeof` anywhere. The condition gets shorter:
  the file's goal no longer matters. `isTypeofOperand` is the predicate that `identifier-read.ts` has.
- A `require("…")` call outside of any function keeps its refusal: it is an import that nobody linked.
- Code quality: no new helper, no second lookup path.

## Verification

`tests/issue-10307.test.ts` compares with Node on WasmGC and linear memory; `tests/issue-10105-esm-require.test.ts` and
`tests/issue-8573-prepared-declared-require.test.ts` answer as before.

The bundle of the package `ws` that stopped at its first line (550 KB) prints Node's answer as a WASI command
(2026-12-28). `typeof require` in a file that Node would run as CommonJS answers "undefined", as before, because js2
compiles such a file as a script unless it needs the CommonJS loader.
