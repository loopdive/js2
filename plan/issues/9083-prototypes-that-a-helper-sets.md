---
id: 9083
title: "Prototypes that a start-up helper sets are known, and so are the methods on them"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 9045]
assignee: "ttraenkler/claude-octane"
---

# Prototypes that a start-up helper sets

## Problem

[9045](9045-direct-calls-on-sealed-instances.md) calls a method directly where every receiver finds it on its prototypes
before the first instance exists and for good (`keptKeys`). deltablue sets the prototypes of its constraints in a helper:

```js
Object.prototype.inheritsFrom = function (shuper) {
  function Inheriter() {}
  Inheriter.prototype = shuper.prototype;
  this.prototype = new Inheriter();
  this.superConstructor = shuper;
};
UnaryConstraint.inheritsFrom(Constraint);
```

The analysis takes a store in a function's body for one that can happen at any time, so each constraint seems to inherit
from its first prototype too, and `new Inheriter()` counts as one of many objects. At the branch point (9d030ea3a2) none
of the four constraint constructors keeps a method.

## Implementation Plan

All in `src/ir/analysis/object-flow/`, except for the last two points.

- `start-up.ts` (new): the shape of start-up code. Which statement evaluates an expression for certain, whether a call of
  a function always reaches one of its statements, whether a statement makes one call.
- `clock.ts`: a moment is a statement at the top of the file plus a fraction. The function that the statement calls runs
  its own statements in order within it (`inOrder`). What the statement itself stores comes after all of them. Where the
  statement makes several calls, their order is not told: all that they store is there when the statement ends.
- `evaluation.ts`: the body of a function that has a context of its own (`contexts.ts`: one call of start-up code) is
  walked with the statement that calls it, not after the file.
- `stores.ts`: a store in such a body is certain where the call is (it calls this function and no other), and no
  statement before it can return.
- `functions.ts`: the object of `B.prototype = new A()`, and of `new F()` in a helper where `F` does nothing, is an object
  of its own (`HEIR`) and not one of the constructor's instances: it is the only one where its place runs once, and the
  constructor can still have a struct. `Object.create` gives one object for each call too.
- `sealed-facts.ts`: a prototype that never has the key need not be the only one of its place; the function that a key
  finds is read at the moment of the first instance.
- `sealed-callables.ts`, `sealed-calls.ts`: a receiver that has no such method gets an arm that throws. deltablue's
  `OrderedCollection` holds variables and constraints, so its calls have both kinds of receivers.
- **Check:** `tests/helpers/sealed-claims.ts` compares the prototype of every instance, each kept key and the function of
  each call with the run, over the Octane programs and over random programs of prototypes set in all these ways.
- **Quality criterion:** no name of a helper in the code; no module above 400 lines; the special cases for a store at the
  top of the file and one in a helper are one path.

## Result (2026-12-24)

Both columns are at 90c62820bd of `claude/ir-sealed-direct-calls`, without and with this change. Own CPU time in one process per run, alternating, on a shared
box with load 2 to 4; the programs are Octane's, compiled for `standalone` on the Prepared path.

| Program | Member calls that run directly | Time before (min / median) | Time after (min / median) |
| --- | --- | --- | --- |
| deltablue | 57.9 % → 97.5 % (108,335 of 111,061) | 1.51 / 1.59 ms | 1.04 / 1.09 ms |
| raytrace | 0 → 0 % (of 81,757) | 49.8 / 51.5 ms | 49.9 / 56.5 ms (no direct call; the medians vary by as much between runs) |
| splay | 88.5 → 88.5 % (the rest is `Math` and `performance`) | same module | same module |
| crypto | 0 → 0 % (of 76,803) | same module | same module |

The shares count the calls `a.b(…)` that ran, in JavaScript with the compiler's facts. The branch point of the shares is
9d030ea3a2, an earlier head.

- **deltablue:** what is left are functions on a constructor (`Strength.stronger`). Its time is now mostly in
  `OrderedCollection.at`, `this.elms[index]`: an element of an array that is no typed one.
- **crypto:** its methods are function declarations (`BigInteger.prototype.am = am3`), which
  [9045](9045-direct-calls-on-sealed-instances.md) gives no typed body, and `am` is picked by a condition.

**Checks.** `tests/helpers/sealed-claims.ts` runs a program next to the claims: prototypes, kept keys, the function of each
direct call, its inputs and results, and that each function that runs was reached by the analysis. No wrong claim in
richards, deltablue, crypto, splay and raytrace, nor in 2,800 random programs on the merged head (9,726 constructors with
a struct, 7,750 kept keys, 1,026 direct calls). 200 random programs compiled: 155 answer as node, the compiler refuses 45.
The same check fails when a step of the proof is taken out: all steps certain, a conditional store certain, the called
function not checked, a store counted from the start of its statement. The random programs do not
notice when each object made to be a prototype counts as the only one of its place; a program of the test file does (see
the review).

**Simplified:** `statementOf` replaces the climb that `stores.ts` had of its own, `runsApart` moved out of `contexts.ts`,
`Clock.stores` replaces the flag for exact code, and a store at the top of the file and one in a helper take one path.

### Independent review (2026-12-24)

A reviewer with fresh context wrote about 90 small programs and a generator of random ones (helpers that make several
objects at one place, leak them, run twice, in a loop, in `try`, in a callback or through `call`; prototypes changed
afterwards), and compared the claims with a run and compiled programs with node and the branch below.

- **Fixed, a valid program ended at start-up.** A constructor calls a method that its prototype gets again later:

  ```js
  function P(v) { this.v = v; } var last = new P(1);
  function extend(to, from) { for (var k in from) to[k] = from[k]; return to; }
  function Base() {} Base.prototype = extend(new Base(), { init: function () { last = new P("text"); } });
  function Middle() { this.init(); } function inherit() { Middle.prototype = new Base(); } inherit();
  function Top() {} Top.prototype = new Middle(); Top.prototype.init = function () {};
  ```

  Until a round finds `init`, `Middle` seems never to end, and then its objects count as having every field from the
  start: also the `init` that a later statement stores. That one hid the inherited `init`, so it was never found.
  `isAlways` (`objects.ts`) now leaves out what only later statements store.
- **Open point closed: the step "the only one of its place" is needed.** With
  `function heir() { return new F(); } first = heir(); c.prototype = heir();` in the helper, a method stored on `first`
  would count as one of `c.prototype`, and a call would run it. The program is in the test file and fails without the step.
- **Noted:** the check of claims on this branch also reports fields of objects whose constructor threw. That is the
  check's fault, not the compiler's; 9117 fixes it.
- **Verdict: ready.**

### Not proven, so left generic

- `Object.setPrototypeOf(B.prototype, A.prototype)` (today's `util.inherits`).
- A function that is called where it stands, `(function (c) { … })(B)`, and helpers inside such a function: they have no
  context of their own, or one for all calls.
- Two calls of helpers in one statement lose their order.
- `var p = new A(); B.prototype = p;`: A gets no struct.
- `Object.assign` and `for (k in from) to[k] = from[k]` store, but never for certain. What only they store is known where
  the object they extend goes into one prototype.
- A method that a helper makes has no typed body.

## Plan: one struct and one body for each class that a helper makes

raytrace makes all 13 classes with one function text:

```js
Class.create = function () { return function () { this.initialize.apply(this, arguments); }; };
```

The analysis now tells the classes apart: each of the 13 has exactly one prototype object, and 11 have fixed, typed
fields. The compiler cannot use it, since constructors, layouts and facts are kept by declaration, and here one
declaration is 13 constructors. **What it would give**, measured with each `Class.create()` replaced by hand by
`function (a, b, c, d, e, f, g) { this.initialize(a, b, c, d, e, f, g); }` at its 14 places: 12 structs, 37.1 % of the
calls direct, **13.5 / 14.7 ms instead of 49.9 / 54.5**. That also saves `apply` and `arguments`, so step 4 is needed.

1. **Name a constructor by the function object, not by its declaration.** `sealed-layouts.ts`: key the layouts by
   `AbstractObject` (its origin is the declaration and the start-up call that made it). `sealed-facts.ts`: the same for
   `constructors`. A constructor is a candidate where its origin is the only one (`isOnlyOne`).
2. **Facts per context.** `Evaluation` keeps one value per expression, joined over all contexts. Keep one per context for
   bodies that `contexts.ts` tells apart, and let accesses, calls and `typeOf` take the context. The body of the inner
   function has as its context the call that made it.
3. **One struct and one body per class.** The class id is the unit id plus the start-up call, as the typed entries of 9045
   derive theirs. The body is lowered once for each, with its own facts; the generic body stays for all other calls.
   `new C(…)` where C is known calls the class's own body.
4. **Forward `f.apply(this, arguments)`** as a direct call where `f` is known, `arguments` has no other use and is not
   stored in, and each direct `new` passes its count of arguments: one typed entry per count. raytrace has at most 7.
5. **Direct calls on an object that is the only one**, with a settled key: `Vector.prototype.add(a, b)` and
   `Strength.stronger(a, b)`. `sealed-callables.ts` asks `current` of the receiver instead of the kept keys of a layout.
   That is most of the 63 % that stays generic in the rewritten program.
6. **Vector:** an instance reaches a conversion to text and Vector is then left out. Call the kept `toString` there.
7. **Solid and Chessboard:** `new BaseMaterial()` at start-up walks its constructor as code of any time, so it seems to run
   the `initialize` that is stored later. Give a start-up `new` a context as a start-up call has one.

Order: 1 to 3 are one change that has no effect alone on raytrace's time; 4 comes with them. 5 is separate and helps
deltablue too. 6 and 7 are small. **Check:** the claims checker already names constructors by function object at run time;
the random programs already make constructors in a helper. **Acceptance:** raytrace itself within 10 % of the rewritten one.
