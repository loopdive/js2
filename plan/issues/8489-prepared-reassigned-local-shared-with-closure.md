---
id: 8489
title: "Prepared IR path: a reassigned local that a closure shares lives in one cell"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: closures
goal: ir-full-coverage
sprint: current
related: [7354, 8490, 8477, 8466, 8471, 8348]
# 2026-12-23 (#8489): `lowerBitwiseOperands`, 16 lines net, taken over word for word from #8471 so that both meet; it
# belongs beside `lowerBitwiseOperand`, its one callee.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #8489 — `let k = 1; const g = () => k; k = 2;`

## Problem

On the Prepared path a function whose closure uses a `let` that anybody writes was refused: "closure inside f captures
non-local binding "k": a slot or nested function has no capture field". Of 36 small programs that share a local with a
closure, 6 printed what node prints on main b8631823f1; the other 30 were refused by name.

The cause is an order. `bindLocalName` gives a name that is written anywhere in the function a slot of the function, and
only afterwards the declaration asked whether a closure shares it (`sharesCell`) and moved a *value* into a cell. A slot
is no value, so nothing moved. Parameters worked because `functionMutations` had an exception that withheld the slot. A
pattern's names, a `for-of` head and a caught error never asked; a `for-in` head had a rule of its own.

## Implementation Plan

1. **One question in one module**, `src/ir/functions/shared-bindings.ts`: `sharedStorage(declaration, checker)` answers
   - `undefined`: no function inside uses the binding; it is stored as before;
   - `"copy"`: nobody writes it after its declaration, so each closure takes its value;
   - `"cell"`: somebody does, in any spelling (`isLexicalBindingWrite`), from any depth of nested function.

   A name declared twice, a function that holds a direct `eval` or a `with`, and a parameter whose arguments object is
   used for more than its length count as written.
2. **Everyone asks it.** `bindLocalName` (declaration, pattern leaf, `for-of` head) before it chooses a slot; a catch
   parameter; a parameter (`functionMutations`, the body's entry); the `i32` counter promotion.
3. **What it replaces:** `sharesCell`, `isCellBinding`, `CapturedBinding` and the `captured` set of
   `function-hoisting.ts`; the cell step after a `let` statement in `lowerVarDecl`; `bindLexicalForInKey` and the
   name-based scan of the `for-in` head.
4. **Which cell.** The cell keeps the type of the value (`f64`, `i32`, or the dynamic value). A value whose type no cell
   holds is refused by name.
5. An accessor in an object literal no longer has its own rule on this path (`isCapturedByOrdinaryDescriptor`): it shares a
   local as any closure does.
6. The parameters of an arrow function with an expression body get their cells at its entry, as a block body's do, and a
   computed key counts as code of the function around the method.
7. `collectOuterWrites` compares bindings and not names on this path, so a write of another `k` makes no mutable capture.

Quality criterion: the choice between slot, copy and cell is made in one function, and no caller has a rule of its own.

## Not in this step

- The head of a `for (let i …)` that is written, which `i++` always does: `sharedStorage` answers `undefined`, and a
  closure that captures it is refused as before. #8490.
- A closure in a parameter list over a parameter that somebody writes (`(a, b = () => a) => (a = 5, b())`): the cell is
  made at the body's entry, after the list. Refused as before, by the capture check, which stays for this reason.
- A write to a parameter inside the list itself (`(a, b = (a = 7)) => …`) ends the compile with "assignment to non-slot
  binding", because the search for written names reads the body only. Main throws too, except where the body also writes
  the parameter and a closure uses it: with an expression body main refuses that function by name, and this step throws.
  No test262 file has that shape. #8490 refuses every such write by name.
- A closure made before the declaration it reads, and a hoisted function declaration that reads a `let` of its function:
  both need a cell with an uninitialized state made at the block's entry (#8477).
- A number that becomes a string (`let k = 1; k = "a"`): refused with and without a closure.
- An async function whose frame would hold a cell stays a named refusal. A generator's frame holds one since main
  0077f74c1a.
- Refused with and without this change, so nothing here shows that they would be right: BigInt values, classes
  declared in functions. `??=`, `||=` and `&&=` write a shared local since main's #8468.
- An Annex B function in a block of a `catch` whose parameter has its name and is shared: refused by name.

## Result

Measured on main b8631823f1 against this change, 2026-12-22.

- The 36-program table: 6 → 23 print as node does. Of the other 13, seven need the copy a `for` head makes for each
  iteration and two have a closure in such a head (#8490), one reads a `let` before its declaration and two are hoisted
  functions (#8477), and one stores a second object into a `let`, which is refused without a closure too.
- **A getter in a loop:** `for (let i = 0; i < 3; i++) os.push({ get v() { return i; } })` answered `3,3,3` for node's
  `0,1,2`, silently. Here it is refused by name; #8490 makes it right. Main is right where the accessor is read in the round
  that made it (three programs of the review, `012`, `3` and `0112`); this step refuses these too, and #8490 brings them
  back. Both are released together.
- test262 has 143 files with a written local that a closure shares (a scan of all 53,575 files with this rule). On the
  Prepared path 6 → 9 of them pass, none is lost. The others stop at something else: classes in blocks, `eval`, spread,
  a built-in as a value.
- Bytes: all 805 rows of `scripts/prepared-byte-identity.mts` are unchanged. Only row 266 of them holds a written `let`
  that a closure shares, and it had its cell before.
- Bytes of the 143 files: 49 compile on both sides and 26 of these change; 13 more compile only now.
- 389 small programs about closures, loops, parameters and keys: 63 → 120 print as node does. None that did stops doing
  so, none that was refused by name throws out of the compile now, and none prints a new wrong answer.
- 20 million calls of a closure that adds one to the counter: a `let` takes 25 ms, a parameter in the same place 130 ms
  (27 and 133 ms before).

## Bitwise operands (2026-12-23)

A shared local's value is dynamic, so a function this issue admits could reach `n = (n + g()) | 0` over an int32 counter,
where the lowering threw out of the compile ("Phase 1 requires matching operand types for '|'"). The cure is the
`from-ast.ts` part of 3db0eeb7d5 from #8471, `lowerBitwiseOperands`, taken over word for word so that both meet.

Still a named abort, with and without this piece: a compound assignment whose left side is no int32 counter any more,
`let r = 0; for (…) { r = r ^ i; r ^= g(5); }` with `g` answering an object ("compound assign RHS has no numeric carrier").
