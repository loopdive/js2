---
id: 9179
title: "An operator beside a variable that only holds Numbers asks for no BigInt"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8378, 8393, 8977]
assignee: "ttraenkler/claude"
---

# An operator beside a variable that only holds Numbers asks for no BigInt

## Evidence

Since #8378 a numeric operator over two dynamic operands may answer a BigInt in
a program that holds one, and its answer stays the dynamic value. Acorn calls
`BigInt(text)` in one place, for the value of a literal, and pays for it
everywhere. On linear memory with a trained profile it took 12.7 ms per parse
instead of 11.1 ms without the caution (25 December 2026, x64, `acorn.mjs`
parses itself, main 4a58c8e4a). That was two thirds of the distance to the Codex
state of handoff PR 8714 (10.1 ms), which was made before #8378.

Taking the caution away for one kind of operator at a time showed where the time
goes: comparisons and `++` cost about 1 % together, arithmetic 11 %. Only about
35 operators of Acorn are concerned, nearly all of this form:

```js
var SCOPE_TOP = 1, SCOPE_FUNCTION = 2, SCOPE_ASYNC = 4;
// …
return (flags & SCOPE_ASYNC) > 0;
```

`flags` may be anything. But a BigInt and a Number have no `&`: the operator
throws, so its answer is never a BigInt. `SCOPE_ASYNC` counted as a possible
BigInt because it is kept as a dynamic value: a function may read it before its
declaration ran, and get `undefined`.

## Implementation Plan

**Target structure.** One new module, `src/ir/dynamic/bigint-values.ts`, with one
question: whether a value may be a BigInt, or an object that converts to one, by
the syntax that makes it and by the stores into the variable that it is read
from. `mayBeBigInt` in `source-dynamic-provenance.ts` asks it before the rules
that it has. Everything else stays as it is.

- It says no for literals, `typeof` and the like, for comparisons, for an
  operator with one operand that is none, and for a variable whose every store
  is none. Everything else may be one: parameters, properties, calls.
- A variable counts only if all its stores are seen. Not seen are a caught value,
  the head of a `for … of` loop, an ambient declaration, the variables of a
  script (another script may change them through the global object) and `var
  arguments`. A function in a block is stored into a `var` of its name, which
  the checker takes for a variable outside: a read of such a name does not count.
- It reuses the list of writes (`preparedOtherWrites`), the fixpoint of the
  provenance, and the helpers for what an expression yields.
- Duplicates that go: `op= → op` was spelled twice (`appliedOperator`), the
  provenance looked an operator up by its text instead of asking
  `isToNumericOperator`, and which prefix operators answer the type of their
  operand now has one place (`isToNumericPrefixOperator`).

**Why not follow BigInts through the whole program.** That was built first: 24
files with 2,400 lines, for which none of Acorn's operators was left. Three
reviews found 141, 48 and 23 ways to hide a BigInt from it, through prototypes,
`super`, accessors, copies and the functions of the language. A BigInt that is
missed throws a TypeError where the program should compute. The small rule needs
no knowledge of objects, and gets nearly all of the gain.

**Acceptance criteria**

- Programs that store a BigInt in a variable in any way answer as in Node.
- Acorn: the same trees on both backends, at least 10 % faster on both.
- Programs without BigInts: the same bytes.
- Quality: one module with one question, no second list of writes or operators.

## Result

Wall time per parse, fastest of ten, median of 4 processes with 6
blocks each, 25 December 2026, main 1778ad72d against this change. The trees are
exact (23 of 23).

| Acorn                          |    main | this change |        |
| ------------------------------ | ------: | ----------: | -----: |
| linear memory, trained profile | 12.2 ms |     10.7 ms | -12 % |
| linear memory, wasm-opt `-O4`  | 18.7 ms |     16.8 ms | -10 % |
| WasmGC, wasm-opt `-O4`         | 18.3 ms |     16.4 ms | -10 % |
| V8, the same run               |  6.1 ms |             |        |

- 4,500 random functions that store Numbers, texts and BigInts in variables
  answer as in Node, and the path refuses the same 34 of them as on main.
- 33 written cases, nearly all with a BigInt that gets into a variable in another
  way, answer as in Node. Breaking the rule in 14 places, one at a time, fails at
  least one of them each time.
- richards, deltablue, raytrace, navier-stokes and splay hold no BigInts: their
  bytes are those of main (WasmGC).
- Not changed, wrong on main already: a function in a block of an inner function
  whose name an outer `let`, or a `var` or `const` of a script, has as well.
