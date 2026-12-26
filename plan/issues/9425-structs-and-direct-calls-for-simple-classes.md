---
id: 9425
title: "Instances of simple classes are structs with direct method calls"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8948, 9045, 9117, 9410]
assignee: "ttraenkler/claude-octane"
---

# Structs and direct calls for simple classes

## Problem

#8948 and #9045 give the instances of a constructor function a struct and their methods direct calls. The same program with `class`
gets neither:

```js
class Node2 { constructor(l, r) { this.left = l; this.right = r; }
  check() { return this.left ? 1 + this.left.check() + this.right.check() : 1; } }
function make(d) { return d ? new Node2(make(d - 1), make(d - 1)) : new Node2(null, null); }
```

The analysis is not the reason: on 51b6bceb2f it finds fixed fields for `Node2` (`left`, `right`: an instance or null) and that every
instance keeps `check`. The refusals come after it:

1. `isPlainConstructor` (`sealed-constructors.ts`) takes only function declarations and expressions.
2. A body for direct calls (`sealed-callables.ts`) has to be a function declaration or expression too. A method and a `constructor` are
   neither, and the function object of a class stands for the class, not for its `constructor`.
3. `sealed-program.ts` asks for the unit of the constructor's declaration. A class has none; its `constructor` has one.
4. A constructor function without a typed body still runs through its function object. That of a class throws, because this way is a call
   and not `new`.

A class at the top of the file is a function object over units of the inventory, one for the constructor and one for each method
(`class-values.ts`). Each is an entry with the dynamic contract, as that of a declaration (#9410), so its typed body can be a derived unit
in the same way. The members of any other class are closures.

## Implementation Plan

1. New `sealed-classes.ts`: `isPlainClass` (top of the file, no `extends` or `super`, only a constructor and methods with plain
   names; static methods are data on the class and stay ordinary) and `codeOf`, the code that `new` runs for a function object.
2. `sealed-constructors.ts` takes plain classes; `sealed-callables.ts` takes their constructor and methods.
3. `sealed-facts.ts`: a class has structs only where its constructor has a typed body and every `new` can call it directly: no spread
   argument, no callee that can be undefined.
4. `sealed-layouts.ts`: `functionOf` gives no class, since calling one throws.
5. `sealed-program.ts`: the unit of the constructor stands for the class. `from-ast.ts` needs nothing: the entry of #9410 fits.

- **What ends the claim** stays with the facts, as for functions: a method that is replaced, `Reflect.construct`, a changed prototype,
  computed keys, further properties, `for-in`.
- **Kept without extra code:** the strict mode, names, `length`, enumerability and the error of a call without `new` belong to the function
  objects, which do not change. The class binding is read before the arguments, with its temporal dead zone.
- **Quality criterion:** no second way to lower a body or an instance; what a class may contain is in one module, and that `new` has to
  call it directly is in `sealed-facts.ts`, next to the same question for functions.

## Result (2026-12-25)

CPU per run in ms, wasm-opt O4, node 22, processes that alternate with the base 51b6bceb2f, minimum / median. The box was shared (load 3
to 12), so the minimum says more:

| | Base | #9425 | V8 |
| --- | --: | --: | --: |
| the program above, depth 20 | 582 / 741 | 210 / 261 | 219 / 241 |
| the same, depth 16 | 29.2 / 37.9 | 2.5 / 3.7 | 3.4 / 4.0 |
| the same with a constructor function, depth 16 | | 2.4 / 3.4 | |
| 20 bodies in an ordinary array that attract each other (`class` with `pull` and `move`) | 3.55 / 3.61 | 0.92 / 0.93 | 0.13 / 0.14 |

The module of the first program shrinks from 59 to 19 KB. The modules of Octane's richards, deltablue, raytrace and crypto, which have no
`class`, are byte-identical to the base.

What was simplified: "can a direct call run this constructor" was asked in one place and is now one predicate for both of its uses; the
function object of an instance has one name (`makerOf`) in `sealed-facts.ts`.

The independent review ran 317 random and 50 written programs. It found none that classes get wrong by themselves, but a counter such as
`let next = 1; class P { constructor() { this.id = next; next++; } }` gave each instance the same number: issue 9470, older, fixed on its own.

## Not part of this

- Field initializers, the most common of what is refused: their unit defines properties on the finished object. A struct needs
  them as stores in front of the constructor's typed body.
- Classes without a constructor, with `extends` or accessors, class expressions and nested classes.
- Constructors with default, rest or destructured parameters, `arguments` or `new.target`.

## Joined with #9150 (2026-12-25)

PR 9155 built the same for classes (#9150), with `extends` and a leading `super(…)`, and reached the shared speed train first. Its way
stays, and `sealed-classes.ts` with `isPlainClass` is gone. What this issue leaves are its tests and `functionOf`, which gives no class.
A class with a static block has structs now.
