---
id: 8944
title: "Object flow in the compiler: which constructors have fixed fields, and of which type"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8869, 8839, 8857, 8899, 8904]
---

# Fixed fields, proven before lowering

## Problem

The analysis of 8869 names the type of every name in Acorn, but only the type view uses it. The compiler reads and
writes each field through a property lookup, because nothing tells it that the objects of a constructor always have
the same fields. Measured ceilings for Octane (2026-12-24, by the lane that owns it): `richards` 1,876 µs today, 87 µs
with typed fields, V8 57 to 67 µs; `deltablue` 4,527 µs today, 85 µs, V8 58 to 61 µs.

The facts have to exist before lowering, since member accesses are expanded one function at a time. The value kinds
that `prepared-value-flow.ts` finds on finished IR come too late for that, and this analysis does not fold type tests
in finished IR: one analysis for each stage.

## Implementation Plan

1. **Move the analysis** from `scripts/lib/type-view/analysis/` to `src/ir/analysis/object-flow/`. The type view
   imports it from there; there is no second copy. What it needs of the tool goes in as a parameter (`proven`).
   `engine-properties.ts` replaces reading the running engine through `node:vm`: the compiler gives the same output on
   every engine, and also runs in a browser.
2. **Analyse a start-up helper once per call.** `inheritsFrom`, `Class.create` and `Object.extend` run once at each
   call from the top of the program, so each call gets results of its own instead of one that joins them all.
3. **Tell int32 from number**: only what bit operations, integer literals and bounded loop counters give.
4. **`src/ir/analysis/object-flow/sealed-layouts.ts`**: for each constructor its fields in the order they are stored, with a type
   each, or the reason why it has none. It also answers which layout a member access has and which function a call runs.
   Typed structs and direct calls are built on it in the Octane lane.

**Reuse:** the whole of 8869, its test programs and the check that runs each program and compares every value with the
type that is claimed for it.

**Quality criterion:** one concern per module, none above 400 lines, no import from the tool, no second analysis of the
same question.

**Acceptance criteria**

- Emitted Wasm stays the same for every program: nothing reads the facts yet.
- 0 wrong claims in the test programs, in Acorn and in a sample of test262.
- Fixed fields for 9 of 9 constructors in `richards`, 11 of 11 in `deltablue`, 9 of 9 in `crypto`. The benchmarks are
  not in the repository, so a test pins the same patterns in small programs.

## Result (2026-12-24)

Constructors with fixed fields; the rest get a reason. `Inheriter` in `deltablue` is one helper that counts once for
each of its calls. Times are for the analysis alone, on the cloud machine of the session.

| Program | Fixed fields | Accesses with one layout | Calls with one target | Time |
| --- | --- | --- | --- | --- |
| richards | 9 of 9 | 205 of 433 | 39 of 89 | 0.2 s |
| deltablue | 11 of 11, `Inheriter` 5 of 6 | 202 of 671 | 81 of 200 | 0.4 s |
| crypto | 9 of 9 | 578 of 1,198 | 212 of 473 | 0.6 s |
| raytrace | 14 of 16 | 293 of 982 | 22 of 165 | 0.5 s |
| splay | 4 of 4 | 119 of 332 | 30 of 94 | 0.2 s |
| Acorn | 10 of 11 | 2,713 of 4,602 | 1,433 of 1,721 | 2.1 s |

`sealed-layouts.ts` stands next to the analysis and not in `src/ir/program/`, which has to stay free of TypeScript.

What it took besides the plan, each in a module of its own:

- `clock.ts`, `property-values.ts`: when code can run first. A statement at the top of the file that stores a property
  replaces earlier values for all code that runs after it (`F.prototype = {…}`, `Strength.REQUIRED = …`).
- `constructor-fields.ts`: follows `this.initialize(…)`, `Base.call(this, …)` and `super(…)` into the functions they
  run, so a field that a parent stores counts as stored from the start.
- `conversions.ts`: a `toString` or `valueOf` of the file runs unseen only for objects that something converts.
- A field whose first value comes from the prototype (`Tree.prototype.root = null`) is allowed where the prototype no
  longer changes once an object exists; the layout marks it `isInherited`.

**For the backend:** an object with fixed fields can still be converted to text or a number, which reads `toString`
and `valueOf` by name. A type says what a read of the field gives after the constructor is done. `target` says which
function runs if the call runs one; the object before the dot can still be null or undefined.

**Tests:** `tests/issue-8944-object-flow-in-compiler.test.ts` and `tests/issue-8869-object-flow.test.ts`.

**Checks:** every program in `tests/fixtures/type-view/programs` runs with each value compared to its type, each object
to its layout and each call to its one target. The same check on 1,453 programs of test262, on five Octane benchmarks
and on Acorn found one wrong claim, an older one (`yield*` whose generator is ended with a value), fixed here.

**Review with fresh context:** found 15 kinds of programs with a wrong claim, among them optional calls in a
constructor, `Reflect.construct` with a third argument, the `next` of a generator taken for the generator function, a
frozen prototype, and `this` of a function that outside code calls. All are fixed, each with a program in
`layouts.js`, except decorators and `constructor(public x)`, which the JavaScript test programs cannot hold. The list
of built-in functions that only keep their arguments (`conversions.ts`) stays apart from the tables of `built-ins/`: a
function that is missing there costs precision and never makes a claim wrong.

**Known gaps:** the namespace pattern `if (typeof A == "undefined") A = {}` leaves `undefined` in every method of
`raytrace`, which costs it most of its direct calls; in a script (not a module) a function that returns `this` counts
as handing out the global object, and with it the constructors.
