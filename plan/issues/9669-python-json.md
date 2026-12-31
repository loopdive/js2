---
id: 9669
title: "Python: the type Any and the module json"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9651, 9657]
loc-budget-allow:
  # 2026-12-26: dryRun needs the private body and allocation sites of the builder.
  - src/ir/builder.ts
---

# Python: the type Any and the module json

## Problem

`json.loads` returns a value whose type only the run knows, and the typed frontend has no type for that. CPython's own `json` is written with closures and
regular expressions, which the frontend does not take.

## Implementation Plan

- **`Any`** is None or a value of a union that contains itself: `bool`, `int`, `float`, `str`, `list[Any]`, `dict[str, Any]`. It is a `UnionType` like
  any other, so text, truth, `isinstance` and what a condition tells need nothing new.
- **What a program does with it without having asked for the type** (`any-code.ts`): Python without types, which asks while the program runs and raises
  what CPython raises. `any.ts` calls it from the places that handle each operation.
- **`Any` where another type is declared** is a checked cast in `adapted`, the one place for conversions. Another value there ends the program with a
  limit error, since Python would go on.
- **Functions without types can declare what they return** (`module.instance`), so they can call themselves.
- **`int(text)`, `float(text)`, `ord`, `chr`** in the prelude.
- **`json`** is a module of our own in Python: `dumps`, `loads`, `JSONDecodeError`.

Quality: no operation has a second implementation for `Any` in TypeScript; what depends on a type at run time is Python in one file.

Acceptance: programs, among them random ones and damaged JSON, print what CPython 3.13 prints on both backends or are refused with the line.

## Result

- Both backends print what CPython 3.13 prints for 120 random programs with `Any` (arithmetic, comparisons, indexes, methods, loops, assignments), for a table of 24
  operations on 10 × 10 kinds of values, and for 130 random programs with `json`, in which more than half of the texts were damaged. The only differences are integers beyond
  2**53 - 1 and slices of dictionaries, which are documented limits. None of these programs is refused.
- **Literals of several types** came with it, since `json.dumps({"a": 1, "b": [None]})` needs them: they get one type (`literals.ts`), as do the two sides of `if … else`, `and` and `or`.
- `+` of lists, `*` of a text, loops over tuples and `==` between lists or dictionaries of two types.
- Speed (2026-12-26, in a container, one run): 200 times `dumps(loads(text))` for a text of 89 KB takes 1.07 s on WasmGC and 1.12 s on linear memory against
  0.27 s in CPython, whose `json` is C code.

## Simplified

- `lowerDict` and the code for lists left `dictionaries.ts` and `lower-expression.ts` for one class in `literals.ts`. The order of instances stands with the other
  comparisons, the names of types in `type-names.ts`.
- Where the frontend translates code only to learn its type, `IrFunctionBuilder.dryRun` leaves no allocation sites behind.
- The programs `algorithms`, `classes` and `numbers` keep the same bytes on both backends.

## Review (2026-12-26)

Found by the review described in [#9678](9678-python-texts.md) and fixed:

- `json.dumps(range(3))` wrote a list. A range is refused for our own modules.
- A program that has a type like `int | None` and never a value of it stopped the compiler: the struct of the type had no place in the module (`program-sealed-classes.ts`).
- A chain of `None if … else None if …` took twice as long to compile with each link. `typeOfOther` in `literals.ts` asks for the type once.
- Limits that stay are in the README: an `Any` as a place, a key, a bound of a slice or in `sum` where the type of the value does not fit.

## Not in this issue

- `Any` at the border to TypeScript, `del` for lists, format strings, `json.load` and `dump`, which need files.
