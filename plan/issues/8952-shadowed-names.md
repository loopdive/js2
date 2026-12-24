---
id: 8952
title: "Prepared path: a name declared again in an inner scope, and a `var` of a parameter's name"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: block-scoping
goal: ir-full-coverage
sprint: current
related: [3783, 7909, 8244, 8477, 8269]
assignee: "ttraenkler/npm-shadow"
---

# #8952 — `redeclaration of 'x'`

## Problem

```js
let i = 1; { let i = 2; g = () => i; }            // refused: redeclaration of 'i'
for (let i = 0; i < 3; i++) {}                    // the same beside an outer `const i`
var p = function path(k) { const path = k + 1; }  // the same: the function's own name
function f(o) { var o = o || {}; }                // the same: the parameter
```

First blocker of braces, jsesc, micromatch and path-to-regexp in the npm corpus (main 685d94bc61, 2026-12-24).

## Implementation Plan

### Cause

#8244 hides an outer binding only in a block that holds no function and names the binding nowhere before its
declaration, because nothing else then watched for early reads. #8477 has since given a name that code may use before
its declaration a checked cell at the block's entry (`functions/entry-lexicals.ts`). A name without that cell which is
hidden from the entry on can at worst be out of scope, which refuses the unit; it can never answer the outer value.

A `var` of a formal's name is the parameter (§10.2.11). `executableStatements` knew that (`sharesSimpleParameter`), the
declaration itself did not.

### Change

- `bindings/block-shadowing.ts`: `hideShadowed` drops the outer local and module binding of each name a block, a
  function body or a `for` head declares. `enterBlock` calls it, so a block that ends a function has it too.
- The names come from `entry-lexicals.ts` (`lexicalNames`, `lexicalListNames`), patterns included.
- Removed: `canHide` and its walk over every block, and `lowerScopedBlock`, which put the bindings back. Nothing needs
  that: each block has its own copy of the scope, and `sameScopeStorage` tells a shadow from the outer binding where
  facts are joined. A `finally` block's scope was the only one that went on after its block; it is joined now.
- `lowerVariableDeclaration` assigns the parameter for `sharesSimpleParameter`; `collectMutatedLetNames` counts it as a
  write, so that the parameter gets a slot.

### Acceptance criteria

- Same answers as Node, closures, TDZ, `finally` and mapped `arguments` included; programs without such a name keep their
  bytes.
- Quality: one place decides what a scope hides; fewer lines in `src/`.

## Result

- `tests/issue-8952-shadowed-names.test.ts`; a review with fresh context compared 300 more programs with Node and main:
  no wrong answer, about 110 programs that main refuses now agree.
- test262 on the Prepared path, 566 files (block scope, `let`, `const`, `for`, samples of functions, `arguments`, `switch`,
  `try` and classes), against main abbc5638d1 on 2026-12-24: 518 pass before, 524 after, none lost.
- `scripts/prepared-byte-identity.mts`: all 805 programs as on main. A function with an unreachable `var` of a formal's
  name grows by a few bytes, since that `var` counts as a write.
- npm corpus: the four packages get past this refusal and stop later. braces and micromatch need Node's `util` module,
  jsesc stops at "ref-cell field brands with one physical key", path-to-regexp at the iteration of a string that the
  checker types as `any`.

## Not done

- A name declared by a `case` clause directly, a formal of a list that is not simple (`(k = 2) { var k = … }`) and a `var`
  pattern with a formal's name (`var { k } = …`) are still refused.
- `for (let i = i + 1; …)` is refused, not a ReferenceError at run time.
- Whether a binding is written is still decided by its name for the whole function (`mutatedLets`), so an inner `let s`
  that is never written may need a slot it cannot have and is refused.
