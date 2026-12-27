---
id: 10220
title: "The compiler's own code for a page no longer brings in every built-in method"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7561, 9168, 8932, 7580]
# 2026-12-27: one condition and its reason in realmReader, which has no smaller unit to go to.
loc-budget-allow:
  - src/ir/objects/source-plain-objects.ts
---

# #10220 — Fewer built-ins in page programs

## Problem

A program of three lines that adds one element to a page is 229 KB (`-O3`, WasmGC). It holds about 140 methods of
`String.prototype`, `Date.prototype`, `Array.prototype` and others, of which it can reach fewer than 60.
`pinDataMethods` (`src/ir/program/native-realm-requirements.ts`) holds every method of each prototype in the program as
soon as one own-property question or definition has a key that is not known. The program asks none. The page library
does:

- `Object.defineProperty(object, name, …)` in the function that all setters share.
- `propertyIsEnumerable.call(value, name)` where a text of an object is needed.

Literal keys alone don't help. Those calls went through the general call of a function value, because
`foldsBuiltinMember` found a store with an unknown key somewhere in the program, often in the same library.

## Implementation Plan

- `src/ir-option/page-library.ts`: each setter defines its own property under its literal name, and the question about
  `toString` and `valueOf` uses literal names.
- `src/ir/realm/builtin-global-binding.ts`: a call like `Object.defineProperty(…)` in a file of the compiler
  (`isValueBridgeFile`) is folded to the built-in, whatever the program stores.
- `src/ir/realm/unspelled-keys.ts` (new): whether the program itself asks for a key that its text doesn't spell
  (`object[key]`, a pattern, a list for `JSON.stringify`, `with`, any mention of
  `Reflect`). Such a key may name any built-in member. These
  programs keep the general calls and with them every method, as before. A key whose type is a number names none.
- `src/ir/objects/source-plain-objects.ts`: a fold in a file of the compiler doesn't say that the program leaves
  `Object` alone, so a program may still replace `Object.defineProperty`.
- Acceptance: the program above holds no method that it can't reach, on both targets; a program that replaces a static
  of `Object` still runs, and so does one that builds the name of a method.
- Code quality: one new module with one question, next to its siblings in `src/ir/realm/`; no new fact in the IR.

## Result (2026-12-27, against main b33385ba7, command line with `-O3`, bytes)

| Program | WasmGC | gzip | Linear memory | gzip |
|---|---|---|---|---|
| Three lines that add an element | 229,236 → 203,974 | 70,837 → 65,679 | 326,848 → 268,522 | 97,140 → 85,590 |
| Calendar of the playground | 358,721 → 332,174 | 95,789 → 90,637 | 491,613 → 426,910 | 135,533 → 121,820 |

- Where a program replaces `Object.defineProperty`, a new member of a page object no longer goes through the
  replacement. Calls that the compiler never folds (`Array.isArray`) still do.
- A page program that looks something up with an unknown text key keeps all methods and grows by about 1 % (the calendar
  measured with such a key: 361,771), because each setter now holds its own definition.
- A key that is declared as a number but is a text naming an unused method stops with js2's "Not supported" error, as
  it does in a program without a page.

Left for #10221: `Object.hasOwn(a, i)` in the value bridge does the same to every program that exports a function
with strings or arrays. A trial saved 12 KB on WasmGC and 41 KB on linear memory. It needs the answer of
`asksUnspelledKey` where the realm's requirements are derived.
