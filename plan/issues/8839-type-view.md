---
id: 8839
title: "Type view: a source file with the types the compiler proves, the open ones as any with the reason, and a count"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [4218, 8838]
---

# Where we prove a type and where we do not

## Problem

A value the compiler cannot type is held as a general JavaScript value, which is what makes code slow. Nothing showed
where that happens or why, so it was also unknown what a better analysis would gain.

`pnpm run annotate:types <file>` prints the program with its types as TypeScript annotations. A type without a note is
proven by the compiler alone; every other one says where it comes from. The counts go to stderr.

```ts
function parse(value: string): number | string {      //| parse(): one of these, held as any
                                                      //| value: known, but held as any
```

Project lead's choices: an open type is `any` with its reason behind the line; a partly known one is as exact as
possible (`number | string`); an `any` from the source is told apart from ours, in the count too.

| Evidence | Meaning |
|---|---|
| proven | the compiler finds the type itself, without TypeScript's types or annotations, and uses it |
| TypeScript | the compiler uses the type because TypeScript infers it |
| annotation | the compiler has the type only because an annotation in the source says so |
| known, unused | the file shows the one type the value has, but the compiler holds it as `any` |
| partly known | the file shows the few types the value has (`number \| string`), held as `any` |
| open | `any`, with the kind of value it goes back to |
| any in source | `any` or `unknown` is written in the source |

## Implementation Plan

- **Observe, do not re-derive.** `loweringTrace` (from 8838) also reports the type of each lowered expression and
  declared name. No second description of the lowering's rules.
- **Tell the sources of a type apart by preparing the same text up to three times** (`scripts/lib/type-view/`): as
  written; with annotations erased (Node's `stripTypeScriptTypes` keeps positions); and with every type answer from
  the in-house analysis (`without-typescript.mts`).
- **What the file shows** (`known-types.mts`; `source-index.mts` has the names of the file, `known.mts` the operators): a least fixpoint over all stores (`identifierWritesOf`), all calls of
  functions whose callers are all in sight, and all returned values. It lives in the tool, not in the compiler: it is
  the measure for the shared flow analysis of 8837, not that analysis.
- **Reuse:** `annotateSource` for the notes, `AbortBodies` for functions the compiler refuses. `annotate-ir.mts` and
  this tool share `scripts/lib/prepare-program.mts`.
- **Quality criterion:** nothing in `src/ir/` but the two trace calls; a normal compile gives the same bytes.

## Result

Acorn 8 (`acorn.mjs`), 2026-12-23, this branch on main 179b35d1bd:

```
               all  proven  TypeScript  annotation  known, unused  partly known  open  any in source
parameters     464       0           0           0              6             2   456              0
results        354       1          20           0            160             8   165              0
variables      660      74          31           0             74            46   435              0
expressions  15501    4823         335           0           1117           275  8951              0

371 of the types from TypeScript also follow from the file, without TypeScript.

why open                                         names and results  expressions
parameter of a method                                          388         1434
result of a method call                                        360         1971
value of a property                                            210         2915
parameter of a function that is used as a value                 50          129
element of an array or object                                   40          193
this                                                             4         2262
result of a call                                                 2           14
caught value                                                     2            2
global or imported name                                          0           31
```

- No parameter is proven: the compiler never looks at the callers, and an unannotated parameter is always `any`.
- Most open types go back to three places: parameters of methods, results of method calls, and property reads. Knowing
  the shape of an object and the target of a method call would close more than any finer analysis of local variables.
- **Checked by running it:** every expression with a stated type (6,481, of which 5,107 are reached) was wrapped in a
  check, and the instrumented Acorn parsed itself, `prettier/index.mjs` and seven small programs. No value had another
  type. The first version had 46 wrong ones, all conditions: the IR holds `a && b` in a condition as a truth value.
- A review with about 100 small attack programs found twelve more faults, among them names that are declared twice and a
  bare `return`. They are fixed, with their programs as tests, or are the compiler answers below.
- Found on the way, not changed here, each a type the compiler itself takes for certain: `JSON.stringify(undefined)` as
  `string`; a script function as unchanged after `this.f = other`; and `-t` or `t * t` counts as `number` for an untyped `t`, because the compiler
  converts with ToNumber. With a BigInt from a property the program then traps, where JavaScript gives a BigInt.

Limits: the file counts as the whole program; a variable's type is one for its whole life, so `undefined` before the
first store stays in it; class fields get no annotation. A program the compiler refuses as a whole has no view, nor has
TypeScript that Node cannot erase (`enum`, `<T>x`).
