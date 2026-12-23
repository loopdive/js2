---
id: 8848
title: "The implicit ToString of an object answers its @@toStringTag on the Prepared path"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7671, 8376, 8600, 8867]
assignee: "ttraenkler/claude-es2015-w16"
---

# `String(o)` of an object with a tag of the program's own

```js
var out = "";
out += String({ [Symbol.toStringTag]: "OO" }); // node: "[object OO]"
```

A silent wrong answer, found by differential testing (ES2015 bug hunt A, repros `ts1`, `ts3`, `z35e`): on the
Prepared standalone path `String(o)`, `` `${o}` ``, `o + ""`, `[o].join()`, a computed key `k[o]` and `o == "…"`
answered `"[object Object]"`. A getter tag, a class getter, a tag on a constructor's prototype and a tag written after
creation did the same. `Object.prototype.toString.call(o)` was already right.

## Implementation Plan

### Cause (measured on main d2e797edd0, 2026-12-23)

`ordinaryToPrimitive` (`src/ir/program/ordinary-to-primitive.ts`) answers an object's absent `toString` with the
constant `"[object Object]"` unless the program can give an object another tag (`ToPrimitiveBuilders.rootToString`).
`conversionBuilders` (`src/ir/program/dynamic-value-chains.ts`) sets `rootToString` to Object.prototype.toString's
algorithm (`tagAnswer`, the same one `.call(o)` uses) for programs holding a keyed collection, a buffer, a Promise,
a realm object, and so on, but not for a program that names `Symbol`, and an object of such a program can carry
an @@toStringTag of its own. The bug therefore went away as soon as the program also held a realm object, for example `console`.

### Target structure

- One condition in the existing list in `conversionBuilders` (since the merge of main, the `tagged` list in its
  `rootToString` helper): where the realm holds `Symbol`
  (`admitted.includes("symbol")`, the same test that `objectTagOf` uses to decide whether to read the tag), `rootToString`
  is `tagAnswer`. There is no second tag reader and no new module.
- The line sits away from the lines that the open PRs change in that list (the `disposableStack` addition, the
  `setsPrototypeOf` condition). `git merge-tree` with all 31 open PRs that touch the file shows no new conflict.

### Acceptance criteria

- Literal, getter, class getter, prototype, later-written and non-String tags agree with node for `String`, a
  template, `+`, `join`, a computed key and `==`/`<`. An own `toString`, `valueOf` and `Symbol.toPrimitive` still take
  precedence. A tag getter's TypeError reaches the caller.
- A program that does not name `Symbol` compiles to the same bytes as before.
- No test262 file of `built-ins/Object/prototype/toString` or with `Symbol.toStringTag` is lost, and no ES5 file is lost.
- Quality: the fix reuses `tagAnswer`, and the change is one condition next to its siblings.

## Result

Tests: `tests/issue-8848-implicit-to-string-tag.test.ts` (5 node-agreement programs; 4 fail on main).

Measured 2026-12-23 with the Prepared census (`--harness real`) on base main d2e797edd0 and on the branch:

| Set | Base pass | Branch pass | Lost |
|---|---|---|---|
| test262 `built-ins/Object/prototype/toString` + every file naming `Symbol.toStringTag` (192) | 79 | 79 | 0 |
| ES5: 150 files of the `s5.txt` sample about `String()`, concatenation, `toString`, `valueOf` | 132 | 132 | 0 |

Size: five programs without `Symbol` compile to identical bytes. Programs that name `Symbol` grow by 154 to 195
bytes, which is the tag read in the shared OrdinaryToPrimitive.

Not part of this fix (named aborts both before and after the change):

- `String(re)` of a RegExp with a tag, and the class getter inherited through `extends`, abort with "call through a value of a
  built-in the realm cannot call".
- `String(Object.create(proto))` stays the `ROOTLESS_CHAIN` abort.
- Known gap: `String(d)` of a Date with a tag of its own aborts with an empty abort detail (`TRAP unreachable`), on
  base too. It is a refusal, not a wrong answer, but the abort should be named.

Follow-up: the condition list that this fix extends has outgrown inline growth. Extracting it into a named predicate
next to `holdsRealmObject` waits until the open PRs that edit the list have landed:
[#8867](./8867-extract-object-tag-predicate.md).
