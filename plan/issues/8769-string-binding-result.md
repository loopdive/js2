---
id: 8769
title: "IR path: a function that returns a top-level string const or let stops at run time"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
depends_on: []
related: [7831, 8373]
---

# IR path: a function that returns a top-level string const or let stops at run time

## Problem

```js
const U = "abc";
function f() { return U; }
f();                         // stops: unreachable
```

Measured 2026-12-23 on main `917c2d0945` with the Prepared path (standalone). The same with `let`, with `return U + "d"`,
and with `let s = U; return s`. The abort site is "dynamic operation dyn.string_carrier has no Prepared intrinsic". An
arrow function is right.

**Cause:** two places answer what storage the binding has, and they disagree.

- The resolver (`module-bindings.ts`) gives a Script's string `let`/`const` a dynamic global.
- The analysis (`TYPED_LEXICAL_STORAGE` in `module-binding-script-var-home.ts`) calls it a typed string. So the function's
  result is typed `string`, and the return needs a conversion the Prepared path does not have.

## Implementation Plan

A string is no typed lexical storage. `irOwnedScriptVarHome` answers "dynamic" for it, as for an object, and in every
source: a `let`/`const` stores no hoisted `undefined`, so a string needs no proof that its source runs first
(`ownsStartup`). The resolver's special case for strings goes away. An annotated string (TypeScript) keeps its refusal.

- **Module:** `src/ir/modules/module-binding-script-var-home.ts`.
- **Removes:** the arm in `module-bindings.ts` that decided the same question again (seven lines).
- **Correctness:** the programs above agree with node, also in modules and in programs of several sources.
- **Quality:** one place decides the storage of an unannotated top-level `let`/`const`.

## Result (2026-12-23, base main `d92547eaee`)

| Check | Result |
|---|---|
| The programs above, and a module's string const | agree with node (`tests/issue-8769-string-binding-result.test.ts`) |
| 236 test262 files outside Temporal with a top-level string `const` or `let`, IR path | 58 pass before and after; none gained, none lost |
| 18 programs of several sources | the five that main runs have the same bytes; eight more work now |
| 31 neighbouring test files | 659 of 665 tests pass; the other 6 fail on main too (`issue-2900`, `issue-4462`, `issue-5163`) |

The gain is in ordinary programs, not in test262.

## Review (2026-12-23, fresh context, and the session lead)

- **Regression, fixed:** the first version refused a string `let`/`const` in a program of several startup scripts, which
  main compiles. Now in the test.
- 81 single-source programs against node: 57 right on main, 67 with the change, none lost, no wrong answer. The 57 have
  the same binary size. 18 programs on the ordinary, WASI and linear paths have the same bytes.
- **Left:** a value of the dynamic binding into an annotated string (`function f(): string { return U }`, TypeScript)
  needs the conversion the Prepared path lacks. Main refuses it at compile time for `let`/`const` and stops at run time
  for `var`; now both stop at run time.
