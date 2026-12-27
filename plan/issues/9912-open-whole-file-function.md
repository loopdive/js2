---
id: 9912
title: "A function that wraps the whole file hides the program from the analyses"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
related: [9895, 7772, 8853]
---

# #9912: open the function that wraps a whole file

Bundlers write `(() => { … })();` around a program to keep its names out of the global scope. Every variable of the program
is then captured by its functions, while the analyses know the most about top-level variables. With #9895 the wrapped
Acorn takes 54 ms a parse, the same program without the function 23 ms. Its source text is also stored twice.

## Implementation Plan

- `src/ir-option/whole-file-function.ts` puts the body of such a function at the top level, before the front end sees the
  text. The function runs once and nothing can call it again, so its body does the same there. Length and lines stay.
- It refuses what would differ: arguments, a name, `this` of the call, `arguments`, `new.target`, `return`, direct eval,
  a second such function, strict code beside sloppy code, a block function in sloppy code, a declared name that exists
  twice, that is used outside the function or that a built-in has.
- A Script stays a Script. The names from the function are no properties of the global object:
  `src/shared/script-global-names.ts` states the ones that are, and the few places that give a script's names to the
  global object ask it.
- Reused: `forEachOwnScopeUse`, `foldedEvalDeclarationNames`, `lexicalNamesOf`, `isProvidedGlobalName`. `isOfTheCall`
  moves from `known-closures.ts` to its walker, so there is one.

Acceptance: the bundle runs at the speed of the program without the function; the same output as Node, also for what a
script can see of its global object; no analysis learns about bundles.

## Result

Parse of Acorn's own text in V8, median of the later rounds, 2026-12-27, together with #9895:

| Program | Before both | #9895 | Both |
|---|--:|--:|--:|
| wrapped and sloppy, with a walk of the tree | 110 ms, 3.44 MB | 54 ms | 29 ms, 2.20 MB |
| wrapped, module | 57 to 66 ms | 48 ms | 38 ms |

Test: `tests/issue-9912-whole-file-function.test.ts` compares with Node. Not covered: a program behind a bridge to the
host, which makes a module of it, and a wrapper that returns or takes arguments.
