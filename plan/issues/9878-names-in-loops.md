---
id: 9878
title: "The exports of a bundle: a loop over names that the file spells is followed name by name"
status: in-progress
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9083, 8948, 9782, 9857]
---

# #9878 — Names that a loop goes through

## Problem

Bundlers give a module its exports with a loop in a small helper. This is esbuild's:

    var __export = (target, all) => {
      for (var name in all) __defProp(target, name, { get: all[name], enumerable: true });
    };

The object flow sees one `name` for all turns, so `target` gets a getter under a key that is not spelled, and that getter
may be any of the functions. From there every property of the object may run any of them, the functions count as called
with anything, and nothing in the module stays known.

Measured on main `611d14cef` (2026-12-26) with Acorn 8.16, bundled by esbuild 0.25.12 together with a function that parses:
of 4,604 property reads **none** is known to run no getter. Without the bundler it is 4,583 of 4,601.

## Implementation Plan

1. `contexts.ts`: beside a call, a turn of a loop is a context, in which the loop's variable is one name. Only for loops
   over names that the file spells, and only where nothing else stores in the variable. What a turn finds also counts for
   the code around it, so that code outside the loop sees the sum.
2. `listed-names.ts` (new; `enumerated` moves there from `statements.ts`): the names of `for (k in o)` and of
   `Object.keys(o)` and `Object.getOwnPropertyNames(o)`, also under another name, found by the value of the callee.
3. `built-ins.ts`: asking for keys, descriptors and prototypes runs no getter. Being called through a variable that is
   undefined at first doesn't change which built-in runs.
4. The one map of constants in `evaluation.ts` goes away: the context answers which name a variable is.

By the values, never by the text or the name of a helper: a minified or a renamed one works too.

**Correctness:** where the names are not all known, where the loop stores in its variable, or where another function lists
them, any property may be the one, as before.
**Quality:** one kind of context with one lookup for calls and turns; no list of bundlers.

## Not in this issue

- Names handed to a callback or to a second function: `Object.keys(m).forEach(function (k) { … })` (Babel) and
  `for (var p in m) __createBinding(exports, m, p)` (TypeScript).
- esbuild's bundles of CommonJS files. There a UMD wrapper asks `typeof exports === "object"`, and its other branch stores
  in the global object.
