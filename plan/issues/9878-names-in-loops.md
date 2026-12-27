---
id: 9878
title: "The exports of a bundle: a loop over names that the file spells is followed name by name"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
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

5. `objects.ts`: the keys of an object are its names and, where it has any, `INDEX` for all its indexes. Up to now a loop
   over a text counted as one over the name `"0"`, so a store under `"1"` was missed.

At most 2,000 turns of one loop are kept apart, and none inside the turn of another loop.

**Correctness:** where the names are not all known, where the loop stores in its variable, or where another function lists
them, any property may be the one, as before.
**Quality:** one kind of context with one lookup for calls and turns; no list of bundlers.

## Not in this issue

- Names handed to a callback or to a second function: `Object.keys(m).forEach(function (k) { … })` (Babel) and
  `for (var p in m) __createBinding(exports, m, p)` (TypeScript).
- esbuild's bundles of CommonJS files. There a UMD wrapper asks `typeof exports === "object"`, and its other branch stores
  in the global object.

## Results (2026-12-26, base main `19559ff71`, four-core cloud VM)

Property reads that are known to run no getter, by the object flow over the whole program:

| Acorn 8.16 with a function that parses | reads | before | after |
| --- | --- | --- | --- |
| esbuild, one module | 4,604 | 0 | 4,585 |
| esbuild, everything in a function | 4,611 | 0 | 4,591 |
| the same, minified | 4,611 | 0 | 4,591 |

The rest are Acorn's own getters and the exports of the bundle. Small programs in the style of webpack and Rolldown work too.

- **Speed:** the minified bundle, which wraps everything in a function, parses its own source in 55.4 ms instead of 68.7 ms
  (best of ten; median 57.3 and 69.5). The types known now give its functions versions of their own.
- **Cost of that:** its size grows from 1,613,054 to 1,984,762 bytes, about what the unbundled module takes, and compiling
  it with `-O3` from 40 to 67 s.
- The bundle that is one module is byte-identical: no pass uses the proof about getters yet. That is the next step.
- 805 small programs (`scripts/prepared-byte-identity.mts`) are byte-identical to main.

## Review

An agent with fresh context found five mistakes in the first version and a slow case. Three made programs trap: a `var` of
the loop's body was one per turn, a function made in a turn found that turn's name in a `var` of the loop, and all indexes
of a text counted as one object. Two were wrong in the analysis alone: `Object.keys(o)[i]` (taken out) and a replaced
array iterator. Two hundred calls of a helper with 200 names took 22 s and take 0.2 s now. All have tests.

## After the merge

`tests/issue-8948-struct-claims.test.ts` compares a run of a program with what the analysis states for each context. It took
every context for a call, so two of its cases failed on main. `tests/helpers/sealed-claims.ts` now also finds the turn of a
loop that code runs in, and checks it against what is stated for the call around the loop.
