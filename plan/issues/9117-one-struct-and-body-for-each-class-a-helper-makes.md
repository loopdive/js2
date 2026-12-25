---
id: 9117
title: "One struct and one typed body for each class that a start-up helper makes"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: l
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045, 9083, 9099]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only (a constructor's typed body, the operands of `+`, bodies of functions told apart); the logic is
# in `src/ir/classes/sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/functions/function-object-lowering.ts
---

# One struct and one body for each class that a helper makes

## Problem

raytrace makes all its classes with one function text:

```js
Class.create = function () { return function () { this.initialize.apply(this, arguments); }; };
```

Since [9083](9083-prototypes-that-a-helper-sets.md) the analysis tells the classes apart, but constructors, facts and
bodies are kept by declaration. One declaration is 13 constructors here, so none gets a struct and no call is direct.
[9083](9083-prototypes-that-a-helper-sets.md) ends with the plan and a rewrite by hand: 49.9 ms, 13.5 ms with structs.

## Implementation Plan

One mechanism: a constructor and a function with a typed body are *function objects* of the analysis (a declaration plus
the start-up call that made it). A declaration with one function object is the simple case of the same code.

- `analysis/object-flow/`: an object's origin names its context; `Evaluation` keeps the value of an expression for each
  context next to the joined one (`valueHere`); layouts are keyed by the object. `steady.ts` (new): expressions such as
  `Geometry.Vector.prototype.add` that give one object for good.
- `classes/sealed-facts.ts`: a *view* is what holds in some code: one for the whole source, one more for the body of each
  function told apart. `sealed-constructors.ts`, `sealed-places.ts`, `sealed-invocations.ts` (new) are split out of it.
- `classes/sealed-invocations.ts`: the forms of a direct call: `o.m(…)`, `f.call(t, …)`, `f.apply(t, arguments)`, and a
  steady callee. Arguments that are handed on are further parameters of the body, so there is one body and not one for
  each argument count.
- `classes/sealed-program.ts`: a function told apart gets a derived unit (`sealed-body`) that only direct calls reach; the
  function object keeps the generic body.
- `new C(…)` runs the typed body directly.
- `classes/sealed-addends.ts` (new): `+` on an instance is a direct call of the `toString` its class keeps.

- A `new` whose object becomes a prototype (`S.prototype = extend(new M(), …)`) has a context of its own, inside the one
  that its constructor was made in, and the calls of one statement run in their order (`turnOf` in `start-up.ts`). A
  constructor then does not seem to run the `initialize` that the helper stores on that object afterwards.

**Quality criterion:** no name of a program in the code, no second path for functions told apart, no module above about 400
lines. **Reuse:** the views replace the maps that `sealed-facts.ts` kept by declaration.
**Correctness:** `tests/helpers/sealed-claims.ts` compares every claim, also those of each context, with a run.

## Result (2026-12-24)

Own CPU time of one run, each module in a process of its own, alternating, after `-O4`, on a shared box. The minima come
from a moment with load 9 and are near a free box; a median contains the load. *main* is a11cb508b1, *before* is
498545f4b4, the head this branch starts from. 24 samples for each module, 36 for raytrace's last two; the first two of
raytrace are 12 samples at load 16.

| Program | main (min / median) | before | with structs | also a context for `new` | size main → before → now |
| --- | --- | --- | --- | --- | --- |
| raytrace | 78.8 / 81.5 ms | 74.4 / 79.6 ms | 2.37 / 2.61 ms | **1.43 / 2.29 ms** | 194,199 → 203,542 → 197,860 bytes |
| deltablue | 2.56 / 3.88 ms | 1.14 / 1.67 ms | not measured then | 1.00 / 1.37 ms | 318,391 → 191,476 → 191,129 bytes |
| richards | 1.25 / 1.76 ms | 0.147 / 0.202 ms | not measured then | 0.148 / 0.247 ms | 257,107 → 151,094 → 151,087 bytes |

V8 needs 1.08 / 1.28 ms for raytrace in the same minute. What brought raytrace down, each step measured as it was made:
structs, typed bodies and direct calls without Vector 30.9 ms; Vector too, once `+` calls its `toString`, 3.0 ms; a first
instance that the others copy, 2.75 ms; structs for the materials, 1.4 to 2.3 ms.

**Checks.** No wrong claim in raytrace (full scene, 15 structs, 847,340 accesses, 147,361 direct calls), deltablue,
richards, splay and crypto, in 1,350 random programs that set prototypes, and in 700 random programs of class helpers
(`tests/helpers/class-programs.ts`: a helper called twice, in a loop and by another helper, inheritance, `initialize`
missing, replaced or throwing, more and fewer arguments, changed `arguments`). 660 of these compiled:
557 answer as node, 21 throw as node does, none gives another answer, and 82 stop at a run-time abort. Of those looked
into, most turn an object without a `toString` of its own into text (`"" + new K()`), which stopped before too. The others
found a bug: `v === undefined`, where the facts give `v` one type and the checker says `any`, was refused, and the whole
function with it. The typed parameters of [9045](9045-direct-calls-on-sealed-instances.md) have it since then; it is fixed
here (`from-ast.ts`), and 58 operators on typed parameters and fields now compile and answer as node.

**Simplified:** `sealed-facts.ts` lost its maps by declaration and three concerns (constructors, places, forms of a call);
`hasOneCall` and `Context.isOrdered` became `turnOf`; the roles of derived bodies are asked in one place
(`isLiftedBodyRole`).

**Changed for other programs:** a program with sealed constructors also changes where no helper makes them: `new F(…)` of
a function expression runs F's typed body directly, and instances copy what the prototype gives them at the start.
A program without sealed constructors keeps its bytes: all 805 programs of `scripts/prepared-byte-identity.mts` give the
same lines as before.

### Independent review (2026-12-24)

A reviewer with fresh context wrote about 110 small programs and a generator of random ones (classes from six helpers, twelve
ways to inherit, `apply` with too few, too many and changed arguments, recursion through `apply`, `toString` and `valueOf`
replaced, prototype fields changed after the first instance, constructors that return objects).

- **Fixed, the compiler ended with an internal error.** A program that never runs the helper compiled before:

  ```js
  var make = function () { debugger; return function (a) { this.a = a; }; };
  function P(a) { this.a = a; } var n = new P(3).a;
  if (n > 5) { const K = make(); n = new K(1).a; }
  ```

  The compiler refuses `debugger`, so `make` gets a body that aborts, and nothing lowered the function in it. The body for
  direct calls was then missing ("references missing body"). Now the unit gets it as one that aborts
  (`withUnreached` in `sealed-program.ts`): nothing can make the function, so no call gets there.
- **Fixed on [9083](9083-prototypes-that-a-helper-sets.md) and merged here:** an inherited method that a later store hid.
- **Fixed, quality:** `describe` and `hasPlainBody` (`sealed-callables.ts`) each spelled the rule for `this`; it is one
  function now, since an instance in `+` needs both to agree.
- **Rebutted:** `lowerSealedCall` is asked twice in `from-ast.ts`. A discarded method call as a statement enters
  `lowerMethodCallWithSourcePlan` directly and not through `lowerCall`.
- **Rebutted:** `isStoredAsPrototype` knows the name `prototype`. That is the language's name, and no name of a program.
- **Verdict: ready.**

### Not proven, so left generic

- What `for (k in from) to[k] = from[k]` stores is never certain. A class extended so has a struct, but its methods can
  also seem to be the parent's, and are called through the generic path.
- A constructor behind a prototype-making `new` that stores through another function (`initialize` that sets fields):
  that function has no context, so its stores seem to come at any time.
- A function made by a helper that makes functions itself, and `apply` with another list than `arguments`.
- `s += instance` and `${instance}`: only `+` calls the class's `toString`; the others keep the class from having a struct.
- With a source map the Prepared path refuses the program anyway; the validation accepts the new role, untested.

### Next costs of raytrace

1. `testIntersection`: `scene.shapes.length` and `scene.shapes[i]`, an array in a field, go through the generic
   read with a test for every type.
2. Allocation: every vector and colour is an object, and `IntersectionInfo` has seven fields.
3. `number | null` fields (`distance`) hold boxed numbers; `shape != exclude` compares by the general rule.
4. `material.getColor`, `wrapUp`: certain stores of `for … in`.
