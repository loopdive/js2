---
id: 7985
title: "Prepared path: whole-program facts about constructors, fields and callees"
status: in-progress
sprint: current
created: 2026-12-15
updated: 2026-12-15
priority: critical
horizon: l
feasibility: hard
reasoning_effort: max
task_type: performance
area: ir
goal: performance
parent: 7682
depends_on: [7998]
related: [7981, 7983, 7984, 7987, 7988, 7990, 7995, 7996, 7354, 743]
assignee: "ttraenkler/claude-perf"
---

# #7985 — Whole-program facts about constructors, fields and callees

Child 4b of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).
It is the analysis both lanes ask: Session B's receiver layouts ask which
constructor made an object and which keys it owns; the typed function bodies
of the Claude lane ask what kind a value has and which function a call reaches.

**Revision 2 (2026-12-15).** The design of revision 1 ("whatever the analysis
does not understand escapes and becomes anything") was prototyped and run on
Acorn before any compiler code was written. It proves nothing there and is
unsound in 31 known ways (see "Why revision 1 was dropped"). This revision
replaces the design. The goal, the consumers and the measurements stay.

## Problem

On the Prepared path a function body knows almost nothing about its values.
In Acorn 8.16.0, 3,770 of 3,813 member reads and 596 of 609 member writes are
compiled for a receiver of unknown kind (`.tmp/acorn-plan/b/hot-functions.md`
§8, main `68cde243`, 2026-12-15), including every `this.pos` inside a method
that is only ever called on a `Parser`. Three consequences:

- A read is a lookup by name instead of a load. A call first reads the
  method, then goes through a wrapper that tests the callee.
- A write tests six other kinds before the object case and carries eight
  TypeError arms.
- A value read from a field has unknown kind, so every use converts it again.

V8 learns these facts by watching the program run. An ahead-of-time compiler
has no run to watch, but it sees the whole program: it can prove them.

## Measurement

One warm parse of `acorn.mjs` by Acorn itself (`parseSelf`), standalone
WasmGC, Prepared path, unoptimised module. Counts are exact (5 identical runs).

| Per warm parse | main `68cde243` | main `28614f83` | Source |
| --- | ---: | ---: | --- |
| Function entries | 24,696,064 | 25,178,519 | call census |
| … of which Acorn's own functions | 936,064 | 936,064 | call census |
| Reads through the fused helper | 3,578,169 | 1,647,737 | call census (#7981 moved 1.93 million to slots) |
| Entries of guarded call wrappers, fallback taken 0 times | 783,289 | 783,289 | call census |
| Kind tests called from Acorn's functions | 4,580,597 | 4,580,597 | call census |
| Truthiness helper / strict-equality helper | 1,174,433 / 768,326 | 1,174,433 / 768,326 | call census |
| Writes through `js.object.set` | 240,890 | 240,890 | call census |

Call census: `.tmp/acorn-plan/census-helpers.md` (2026-12-15, main
`68cde243`) and `.tmp/census/census.json` (2026-12-15, main `28614f83`), both
made with `census-helpers/census.sh`; the script moves into the repository
with #7986 (the tracked benchmark).

The same parse counted on the JavaScript source (V8 12.4 block coverage, no
optimisation, `hot-functions/dynamic-counts.mjs`, 2026-12-15; these are
executions of source sites, independent of the compiler):

| Construct | Executions per parse |
| --- | ---: |
| Named reads, all | 5,941,712 |
| … data reads on `this` | 2,744,675 |
| … method reads on `this` for a call | 1,159,912 |
| … reads of the token-type table `types$1.X` (values fixed after start-up) | 303,134, plus 115,694 `case` tests |
| Named writes on `this` / on other objects | 776,131 / 137,964 |
| Equality tests / truthiness tests | 862,240 / 1,491,217 |
| `new` | 41,147 |

What Acorn's source does that an analysis must understand, counted with
`.tmp/facts-census/syntax-census.mjs` (2026-12-15, Acorn 8.16.0
`dist/acorn.mjs`, 354 functions):

| Construct | Sites |
| --- | ---: |
| `this.k` read / `this.k = v` / `this.m(...)` | 850 / 254 / 1,132 |
| `x.k = v` on another object / `x.m(...)` | 615 / 421 |
| Computed read / computed write (none on `this`) | 63 / 20 |
| `X.prototype.m = function` directly / through one of 11 aliases `var pp = X.prototype` | 13 / the rest |
| `f.call(this, …)` and `.call` on two built-ins | 6 |
| `this` passed as an argument / stored in a variable | 12 / 3 |
| `new this(...)` (static methods of `Parser`) | 3 |
| `Object.create(null)` / `Object.defineProperties` / `Object.keys` | 7 / 1 / 1 |
| `for`-`in` / `delete` / `arguments` (one function) | 3 / 3 / 1 |
| `class`, `eval`, `with`, `__proto__`, spread, accessor literals | 0 |

What the best possible analysis could prove, measured by running Acorn's
source with every site instrumented (`.tmp/acorn-plan/dynamic-facts/report.md`
and `observed.json`, 2026-12-15, V8 12.4, one warm self-parse plus the 23
corpus inputs; 10,004 sites, 19,197,892 site executions per self-parse, 354 of
354 functions entered):

| Observed at run time | Share |
| --- | ---: |
| Read sites that see one receiver class | 1,051 of 1,051 |
| Named reads that find an own data property | 99.5 % of 5,042,567 (18,583 reach a prototype getter, 6,352 find nothing) |
| Values with one kind (apart from `null` and `undefined`) | 96.9 % (99.9 %) |
| Method call sites with one callee | 660 of 660 (1,644,705 calls; 29.1 % are built-ins, `charCodeAt` alone 332,553) |
| Writes that overwrite an existing key / add a key | 77.8 % / 22.2 % of 919,042 |
| Receiver classes by executions | `Parser` 62.2 %, plain objects 17.2 %, strings 5.8 %, `TokenType` 3.6 %, arrays 3.3 %, `Node` 2.8 % |

This is a ceiling, not a yield: it says the program is monomorphic, not that
a sound analysis can prove it. The yield of this design is measured by the
prototype (acceptance criterion 3).

### Why revision 1 was dropped

A prototype of revision 1 as written (1,666 lines, kept in
`.tmp/acorn-plan/review-7985/soundness/proto-check/snapshot/`) was run on
Acorn 8.16.0 plus the corpus driver (`acorn-probe-P0.out` and
`acorn-probe-P4.out` in `proto-check/`, 2026-12-15):

| Result on Acorn | Revision 1 |
| --- | ---: |
| Constructors closed | 0 of 11 |
| Abstract objects escaped | 1,074 of 1,351 |
| Calls with an unknown callee | 1,534 |
| Writes that land on "any object" | more than 900 |

The cause is a cascade, not a missing rule. One call with an unknown callee
(`this.options.onComment(...)`, `words.replace(...)`, `array.push(...)`)
escapes its receiver. The receiver's prototype chain ends at
`Object.prototype`, which escapes too. From then on every method lookup can
find anything, every method can be called on any receiver, and its writes land
on every object.

The same reviewer wrote 222 small hazard programs
(`proto-check/cases.mjs`, run by `check.mjs`): 191 are contained in the
prototype's answers and 31 contradict them (list in `check.out`). So revision
1 was too weak and unsound at once.

The existing constructor analysis of the legacy pipeline (`src/ir/fnctor-*.ts`)
is no base either: on Acorn it types 0 of 11 constructors
(`.tmp/acorn-plan/fnctor-on-acorn.md`, 2026-12-15).

## Implementation Plan

### Three decisions

**1. Closed world.** A module compiled for the standalone target has zero
imports (checked on the compiled Acorn module: `imports: 0`). All code that can
ever run is the program (the entry module and its static imports) or a
built-in of our own runtime. So:

- a callee set is always a set of program functions and built-ins: "unknown
  callee" does not exist;
- "escaped" does not exist: the properties of an object change only through
  the program's own syntax and through what a built-in is stated to do;
- built-in objects (`Object.prototype`, `String.prototype.charCodeAt`, the
  global object) are ordinary objects of the analysis with their initial
  properties from a table, so a program that replaces
  `String.prototype.charCodeAt` is modelled, not assumed away;
- the host is modelled exactly (decision 3).

The analysis runs where `nativeDynamicLane(policy)` holds
(`src/ir/source-dynamic-contracts.ts`: WasmGC backend, standalone target), the
lane where closures are function objects and "zero imports" was checked. WASI
follows when its imports and its start-up export are modelled.

**2. Sound or off.** Where the analysis has no exact or conservative rule, it
produces **no facts for the whole program** and records the reason and the
site. There is no "continue with less" mode in the first version. A program
that is off compiles exactly as today. Off reasons in the first version:

- a syntax kind without a rule: classes, generators, async functions, `with`,
  direct `eval`, dynamic `import()`, decorators (everything in ES5 plus what
  Acorn and the corpus driver use has a rule);
- a built-in without a summary that a call can reach: `Function`, indirect
  `eval`, `Reflect.*`, `Proxy`;
- a host value the boundary rule cannot type.

The report lists the reasons, so the next rule written is the one with the
largest measured yield.

**3. The boundary is what the host can do, and four holes are closed first.**
Probes of a compiled module with `deferTopLevelInit: true`, which the Acorn
corpus driver and the test262 runner use (outputs in
`.tmp/acorn-plan/review-7985r2/soundness/compiled/` and
`.tmp/acorn-plan/review-7985r2/pipeline-fit/probes/`, main `c44cbb9c41`,
2026-12-15):

| Observed | Consequence |
| --- | --- |
| An export called before `__module_init` runs on the unbuilt heap: `var limit = 7` reads as 0, and what the call writes is overwritten by start-up | every fact about start-up is false in that window |
| A second `__module_init` runs the top-level code again | "written once at start-up" is false today |
| Exports still run after a start-up that did not complete, whether it threw or trapped (an abort body, a stack overflow) | code runs on a half-built heap |
| An exported binding (also a `const`) is a Wasm global the host can write | a fact about that binding can be made false from outside |

[#7998](./7998-prepared-module-boundary-evaluate-once.md) closes them with one
rule: an export runs only after start-up has **completed**. A start-up that
does not complete, by a throw or by a trap, leaves the module closed;
`__module_init` runs at most once whatever its outcome; an exported binding is
read-only for the host. With `deferTopLevelInit: false` the first three cannot
happen, because start-up is the Wasm start function and its failure fails
instantiation. #7998 is a correctness change on its own and a prerequisite for
every fact about start-up; this issue depends on it.

With the holes closed the host may: run start-up once; then call exported
functions any number of times, in any order; read exported bindings. A trap
in the middle of an export call leaves what the call had half-done, and the
host can call again: no fact may assume that a function ran to its end. A value
the host passes in is what the export's signature can deliver: a number for a
parameter declared `number`; otherwise any primitive, any object the program
handed out (an export's result or an exported binding; not what is reachable
from it, since a WasmGC object is opaque to the host), or a host reference
that is no program object. A program whose runtime can receive such a foreign
reference is off until its handling is modelled. In the Acorn corpus driver
every export takes and returns numbers, so nothing is handed out.

### Values and heap

A value fact is a set of atoms:

| Atom | Stands for |
| --- | --- |
| a primitive kind | every value of that kind (`number`, `string`, `undefined`, ...; a well-known symbol by name) |
| `fn(F)` | the function objects made by function-like `F` |
| `proto(F)` | the prototype object created together with `fn(F)` |
| `inst(F)` | the objects made by `new` on `fn(F)` |
| `obj(site)` | the objects made at a literal, or by a built-in at a call site |
| `realm(name)` | one built-in object |
| `wrap(kind)` | the wrapper object a sloppy function sees as `this` for a primitive |

An atom is a **singleton** when it stands for at most one object at run time:
a built-in object, or an object created by a top-level statement that is
executed exactly once.

Per abstract object: one cell per named property; one cell for all index
names (`"0"`, `"12"`, also `"-1"` and `"1.5"`, which a number key can produce);
one cell for writes whose string key is unknown; cells for well-known symbols;
the prototype link, as a set. A cell holds data values and, separately, the
getters and setters that may be installed, plus three flags: may be deleted,
may be non-writable, may be non-enumerable.

A variable is one cell per binding, shared by all closures. In a Script, a
top-level `var` or function declaration and the property of the same name on
the global object are one cell. `undefined` is in a cell unless a write is
proved to come first.

The heap does not order writes (it is flow-insensitive). Order is recovered
only where a fact needs it: start-up against later calls, and a constructor's
own body (see "Presence").

### Rules follow the language specification's steps

The 31 contradicted programs all come from one mistake: treating an operation
as its common case. Each rule below models the specification's steps,
including the calls the program did not write.

1. **A write runs `[[Set]]`.** `x.k = v` adds `v` to the own cell and calls
   every setter that the chain may hold for `k`, with the receiver as `this`.
   An inherited accessor or non-writable property means the own property may
   never be created.
2. **`__proto__` is an accessor on `Object.prototype`.** Its setter changes
   the receiver's prototype link. A write with an unknown key may be
   `__proto__`, `prototype`, `length` or any name with a setter.
3. **A read walks the chain unless presence is proved.** A cell that may hold
   a value is not thereby present. Getters found on the way are called with
   the original receiver.
4. **Conversions call user code.** Every position that converts a value to a
   primitive, a number, a string, a property key or an object calls
   `Symbol.toPrimitive`, `valueOf` and `toString` of a value that may be an
   object: operators, template literals, computed keys, `in`, comparisons,
   `++`, compound assignment, and the receiver and arguments of built-ins.
5. **A built-in's summary states what it reads and calls.**
   `RegExp.prototype.test` calls the receiver's `exec` and reads `lastIndex`;
   `String.prototype.split` reads `Symbol.split` of its argument; `String` of
   an array calls `join`; array methods read `constructor`; a callback gets
   its arguments and its `this`.
6. **Every assignment target is a target**: the head of `for (p.pos in o)`,
   destructuring with member targets, compound and logical assignment, `++`.
7. **`this` is bound by the form of the call**: `(0, p.m)()`, a detached
   method, a tagged template, an optional call, `call`, `apply`, `bind`, a
   built-in's callback, a constructor called without `new`. A sloppy function
   receives the global object for `undefined` and `null`.
8. **`new F` yields `inst(F)` or any object `F` returns.** The prototype of
   `inst(F)` is whatever a read of `F.prototype` may yield at that point.
9. **`catch` receives the program's thrown values and the errors the runtime
   creates.**
10. **`arguments`** holds all arguments and, in a sloppy function with a
    simple parameter list, aliases the parameters in both directions.
11. **Start-up order.** "Written once at start-up" needs a top-level statement
    that is certainly executed: not inside `if`, a loop, `try`, `switch`, a
    short-circuit, a conditional expression or an optional call. A function is
    start-up reachable when any call, explicit or implicit, leads to it from
    top-level code.

### Presence, per field and per read

Session B's layouts need to know that a field is there, not only what it may
hold. Presence is its own answer.

For a constructor `F` and a key `k`, the field is:

- **definite** when every path from the entry of `F` to a normal exit (the
  end of the body or a `return`) passes a write `this.k = e`. This is computed
  on the control-flow graph of the body, with `break`, `continue`, labels,
  `switch` fall-through and `finally` as ordinary edges, not from a list of
  statement shapes: an `if` whose two branches both write `k` counts (Acorn's
  `Parser` writes `pos` that way), and
  `do { if (skip) continue; this.k = 1; } while (false)` does not. Otherwise a
  field written in `F` is **conditional**. A key written only outside `F` is
  **late**;
- **chain-clean** when neither an `inst(F)` itself nor an object on its
  prototype chain may hold an accessor or a non-writable property named `k`
  (a `defineProperty` on the instance counts, also with an unknown key), and
  nothing may freeze, seal or prevent extensions of an `inst(F)`;
- **not deletable** when no `delete` with that key or an unknown key reaches
  an `inst(F)`.

A read of `k` on a receiver that is exactly `inst(F)` is **own-present** when
the field is definite, chain-clean and not deletable, and the object cannot be
seen between its creation and the write of `k`:

- the read is not in a function that a call made by `F` before that write can
  reach. A read located in `F` itself qualifies only when its receiver is
  `F`'s own `this` and the write dominates it; a read of another object's `k`
  inside `F` is judged like a read anywhere else (`F` can construct a second
  `F` before its write and pass it `this`);
- no value that may be an `inst(F)` is stored (in a property, an array, or a
  variable that outlives the call), captured by a new closure or thrown before
  the write, by `F` or by a function such a call reaches. Otherwise a
  constructor that throws after that point leaves a reachable object without
  `k`, and no read of `k` anywhere is own-present. Passing `this` to a callee
  is not a store: the callee is covered by the first condition.

Only an own-present read may skip the chain walk and leave out `undefined`,
and only for such a read is the field's kind the union of the values written
to the cell.

Two more presence proofs exist. Each needs the same conditions on its own
object as the proof above: chain-clean, extensible and not deletable. Without
them a setter on `Object.prototype` or a `preventExtensions` makes the one
write a silent no-op.

- A **frozen value**: a cell of a singleton whose only write of any form (an
  assignment, a write with an unknown key, `defineProperty`, a built-in's
  write) is one certain top-level statement, read from code that cannot run
  before start-up has completed (decision 3). Examples: a prototype method, a
  token type.
- An initial property of a built-in object that nothing may delete, redefine
  or overwrite.

This answers the open question of revision 1: `Parser` calls `this.enterScope`
before it writes `regexpState`. A read of `regexpState` inside what
`enterScope` reaches is not own-present; every other read of it is.

### Precision that Acorn needs

Each is a general rule; each is here because the prototype of revision 1
showed its absence costs most of the program.

- **Key loops.** `for (k in S) { D[k] = S[k] }` with `k` not assigned in the
  body is analysed once per key of `S`, when `S` has no write with an unknown
  key. Without it Acorn's `getOptions` and `copyNode` merge every field of the
  options object and of `Node` into one.
- **Key kinds.** A key that can only be a number touches the index cell only.
- **Only reachable code counts.** A function body contributes when a call
  reaches it. Roots are top-level code and the entry module's exports. Acorn's
  own `export { ... }` is an internal edge, not the boundary.
- **Logical operators filter.** `a || b` drops the values of `a` that are
  always falsy; `a && b` drops its objects.
- **Guards filter a local binding.** A read of a parameter or variable in code
  guarded by a test of that binding (`if (x)`, `x === undefined`,
  `typeof x === "number"`, and the default-parameter idiom
  `if (x === void 0) x = e;`) sees only the values that pass the test, when
  nothing assigns the binding between test and read and no closure assigns it.
  Never applied to a property. Without it `this.pos = startPos` under
  `if (startPos)` makes `pos`, the most-read property of the program,
  `number | undefined`, and no typed field is possible.
- **Lookup per receiver atom.** `x.m(...)` resolves `m` for each atom of `x`
  separately. A site whose receiver may be an array or a `Node`
  (`node.body.push(...)`) has the callee `Array.prototype.push` under a kind
  test; the consumer keeps that test and drops the lookup.
- **Missing arguments** add `undefined` to the parameter.

### The facts (the contract with Session B)

Agreed on the coordination thread (comments
[7740554471](https://github.com/loopdive/js2/pull/7526#issuecomment-7740554471),
[7742343137](https://github.com/loopdive/js2/pull/7526#issuecomment-7742343137),
[7742806749](https://github.com/loopdive/js2/pull/7526#issuecomment-7742806749)).
Each row is its own answer; none implies another.

| Family | Question | Answer |
| --- | --- | --- |
| **Constructor identity** | Which function-like made this object? | the receiver's atoms are `inst(F)` for one `F` |
| **Field presence** | Is `k` an own data property of the receiver at this read? | own-present, conditional, late, or unknown (above) |
| **Value kind** | Which kinds may the field hold? | the union of the values written to the cell; with `undefined` unless the read is own-present |
| **Value stability** | Does the property keep one value after start-up? | frozen value (above) |
| **Callable identity** | Which function does this call run? | the callee's atoms are one `fn(G)` or one built-in; for a method call, the read resolves to a frozen prototype member and no instance owns the name |
| **Effects across a call** | Which facts can a call change? | per function, over everything it may reach: the `(constructor, field)` cells it may write, and whether it may add, delete or redefine a key |

The identity of a field is **the owner plus the canonical key**: the owner is
the `IrUnitId` of the constructor's function unit, the key is the property
name. An ordinal is a layout hint the backend may ignore. A constructor
without a unit of its own gets no field facts (the report counts them).

A read site answers with one of three cases, or `unknown`:

1. **own data** of constructor `F`, field `k`, with its presence;
2. **resolved on the prototype**: a frozen data value, or an accessor with one
   known getter (18,583 reads per parse in Acorn); requires that no instance
   owns `k`;
3. **absent**: no object on the chain has `k` (6,352 per parse).

A read of a field that is not own-present must still be able to reach a
prototype getter or `undefined`: the consumer keeps the generic continuation.

A value set that is not exact is still an answer, and Acorn makes that the
normal case: `type = keywords[word]` is a read with an unknown key on a plain
object, so the `type` field of `Parser` soundly holds a `TokenType`,
`undefined` and the members of `Object.prototype`. The consumer picks the
cheapest sound form for the set it gets:

| The set is | The consumer emits |
| --- | --- |
| exact: one constructor, or one primitive kind | no test |
| the same plus `null` or `undefined` | one null test |
| one constructor among other atoms | one type test, with the generic operation as fallback |
| without `number`, `string` and `bigint` | a reference comparison for `===` |
| anything else | today's code |

Two things the facts never say: that a hit in one of #7981's slots proves which
object holds a property, and that a property name means the same on two
unrelated objects. Every fact is about abstract objects, never about a name.

The typed entry of a function (`this`, parameters and result as kinds or
constructors, and the complete list of its callers) is derived from the same
value facts; its consumer is #7988.

### Where it lives

**When it is built: on the first question.** `buildProgramFacts` is pure and
nothing calls it during a compile until a consumer asks. So this issue changes
no compile, a program that asks nothing pays nothing, and the tests and the
coverage report call the function directly. The first consumer issue adds the
one hook: a lazily built member on `SourceUnitLowering`, created in
`src/ir/program-source-units.ts` (419 lines; `src/ir/program-source.ts` has
1,615 and may not grow), first read after the select refusal and before
`programDynamicContracts` (`src/ir/program-source.ts:1347` and `:1390` on
`c44cbb9c41`), because a typed function entry must be known before closure
contracts and signatures are fixed. An exception inside the analysis is an off
reason (`internal-error`), never a compile failure; a test asserts that the
hazard corpus, Acorn and the test262 sample never report it.

**How an answer reaches the IR: in the operation the consumer emits, not in a
side table.** `factsAt(node)` is a pure lookup by the syntax node the lowering
already holds: a unit that is lowered twice gets the same answers, and a node
the reader has not seen answers "unknown". The lowering turns an answer into
IR in the form the consumer's issue defines:

| Answer | Carried by | Issue |
| --- | --- | --- |
| a read of a proved own field | the fixed-field read with owner, key and presence (the contract with Session B) | #7987 |
| a call with one callee | the direct call of that unit | #7988 |
| kinds of a parameter or a result | the function's signature | #7988 |
| the kind set of any other value | its IR type: `{ kind: "dynamic", tag }` exists (`src/ir/core/types.ts`), a set of tags extends it | #7987 |
| a frozen value | the constant, or the read of a cell the backend may cache | #7990 |

`knownKinds` (`src/ir/program/dynamic-value-chains.ts`) then learns from those
types and instructions exactly as it learns today from a boxed literal. The
answer types are defined in the solver directory, which `ir-program` may
import. Nothing in the middle end has to keep a table in step with rewrites.

The layering rules (`scripts/compiler-boundaries.json`, checked 2026-12-15 on
main `9eaea0239f`) decide the split: layer `ir-analysis` may import only
`ir-analysis`, `foundation`, `ir-core` and `wasm-model`; the `typescript`
package is allowed only in `frontend-ts`, through `src/frontend/typescript.ts`;
a clean module may not import an unmigrated one. So the analysis is two
directories, both clean from the first commit.

**The solver: `src/ir/analysis/program-facts/` (layer `ir-analysis`).** No
syntax tree, no `typescript` import. Its input is a list of constraints over
numbered cells and sites.

| Module | Concern |
| --- | --- |
| `atoms.ts` | atoms and value sets |
| `heap.ts` | abstract objects, cells, flags, prototype links |
| `constraints.ts` | the constraint forms the reader emits (flow, read, write, call, construct, convert, delete, key loop) |
| `solver.ts` | the worklist; a rule fires again when a set it read grows |
| `rules/property.ts`, `rules/call.ts`, `rules/convert.ts` | the specification steps for reads and writes, for calls and `this`, for conversions |
| `realm/*.ts` | what a call of each built-in does (the summaries), one table per family (object, function, array, string, regexp, error, global), keyed by the catalog's intrinsic ids. Which built-ins exist and with which attributes is **not** restated here: see the reader |
| `boundary.ts` | what the host may call and pass |
| `phases.ts` | start-up reachability and frozen values |
| `presence.ts` | the presence classes and the per-read proof |
| `answers.ts` | the fact families above, derived from the solved heap |
| `index.ts` | `solveProgramFacts(constraints): ProgramFacts \| ProgramFactsOff` |

**The reader: `src/frontend/program-facts/` (layer `frontend-ts`).** It turns
source files into constraints and maps syntax nodes to site numbers.

| Module | Concern |
| --- | --- |
| `scopes.ts` | which binding an identifier names (see below) |
| `statements.ts`, `expressions.ts`, `members.ts`, `calls.ts`, `functions.ts`, `patterns.ts` | constraint generation, one module per syntax family; a node kind without a rule switches the analysis off |
| `sites.ts` | syntax node to site number, function-like to `IrUnitId` (the map is passed in by the caller, typed with the clean `src/shared/contracts/ir-identity.ts`) |
| `realm-heap.ts` | the initial heap from `NATIVE_REALM_CATALOG` (`src/runtime/contracts/native-realm-catalog.ts`, layer `runtime-contracts`, which the reader may import and the solver may not): every built-in object, its properties and their attributes. A family the catalog lacks is added to the catalog, or reaching it is an off reason |
| `index.ts` | `buildProgramFacts({ sourceFiles, entry, unitIdByDeclaration })`, and `factsAt(node)` for the lowering |

Inputs, as the pipeline has them: `entry` because the roots are top-level code
and the entry module's exports (`src/ir/program-source.ts:1443-1454`);
`sourceFiles` also holds one script per literal `eval` or `Function` text
(`src/ir/literal-dynamic-code.ts`), which the reader skips, and a program that
can reach one is off. Every function-like has a unit id before lowering
(measured on Acorn 8.16.0: 354 of 354; 313 function expressions owned by the
module-init unit and 41 top-level functions; all 11 constructors are
`var X = function X(...)`). Two exceptions are named, not guessed: top-level
code has no entry in `unitIdByDeclaration` (its id is
`moduleInitUnitIdBySourceFile`), and a closure lowered with
`preserveDerivedIdentity` gets a derived id.

Changed in this issue: nothing outside the two new directories and
`scripts/compiler-boundaries.json`. No lowering or legalization arm changes,
and no pipeline module gains a parameter without a reader.

**Scope resolution.** Two resolvers exist today. `bindingScope`
(`src/ir/analysis/ast-scope.ts:315`) is a checker-free walk with hoisting,
`catch`, loop heads, imports and Annex B, but it is private to an unmigrated
module, and the lowering does not ask it: it asks the type checker
(`src/ir/program-source-units.ts:140-146`). The reader can import neither, so
`scopes.ts` is a third, clean resolver for ES scoping (`var`, `let`, `const`,
function and class names, parameters, `catch`, imports and exports across the
program's modules). A test makes the three agree: for every identifier of the
Acorn corpus and of the hazard programs, `scopes.ts` and the lowering's
resolver name the same declaration. Folding the three into `scopes.ts` is
filed with slice 1 as its own issue.

It asks neither the type checker nor any module under `src/codegen/`.

**One source of facts.** The Prepared path already answers some of these
questions from syntax. Two answers to "is this still the built-in" on one path
can disagree, so each existing analysis gets a fate, and until its row is done
a test asserts that it never says "yes" where the facts say "no":

| Existing | Where | Fate |
| --- | --- | --- |
| `prototype-method-targets.ts` (a guess that a run-time guard confirms) | `src/ir/analysis/` | replaced by callable identity in #7988 |
| name-based call resolution in `prepareSourceDirectCalls` | `src/ir/program-source-direct-calls.ts` | #7988; it holds none of Acorn's method calls today (identifier callee, terminal target, no `this`) |
| `foldsBuiltinMember`, `pristineBuiltinGlobal` with `realmMemberFacts`; `sourceMayPatchPrototype` and siblings | `src/ir/builtin-global-binding.ts`, `src/ir/realm-member-writes.ts`, `src/shared/intrinsic-prototype-writes.ts` | become the answer for a program that is off: the call sites ask one function, which answers from the facts when the program has them and from the old predicate otherwise. That function lives beside the old predicates (they are unmigrated, so the clean reader cannot import them). Done in #7989, the first consumer of "this is the realm's own function" |
| `postStartupCallableUnits` | `src/ir/program-startup-proof.ts` | the same rule as `phases.ts`; it answers the empty set unless start-up is the Wasm start function. After #7998 a deferred start-up is as safe; `phases.ts` takes the rule over in #7990 |
| `buildIrUnitTypeMap` | `src/ir/propagate.ts` | stays for terminal units with declared types (41 of Acorn's 354 functions); typed entries from facts are #7988 |
| `keyValues` | `src/ir/key-values.ts` | stays: it answers a different question (the keys one expression can produce, locally). The reader cannot import it (unmigrated); the facts derive key sets from the solved values |
| `src/ir/fnctor-*.ts` | legacy pipeline | not touched; retired with the legacy compiler |

A callee fact for #7988 is the unit id of the function plus whether its
function object is a singleton: a closure call still takes its environment
from the function value.

### How soundness is checked

1. **The hazard corpus.** The 222 programs of `proto-check/cases.mjs` become
   unit tests (`tests/program-facts/hazards/*.test.ts`, grouped by rule), plus
   the programs the prototype's attack rounds add. Each program runs under
   Node, records what a marked site really sees, and the test asserts that the
   analysis's answer for the site contains it. A program the analysis is off
   for passes only if the off reason is the expected one.
2. **The dynamic oracle.** Every observation in `dynamic-facts/observed.json`
   (10,004 sites, self-parse plus 23 corpus inputs) must be contained in the
   static answer of its site. One miss fails the test. This cannot prove
   soundness; it finds its absence on the workload.
3. **Checked builds, in the consumers.** A consumer that uses a fact can emit
   an assertion of it. #7987 and #7988 run the Acorn corpus, the equivalence
   suite and a scoped test262 sample in that mode before release.

### Slices

1. The solver with `atoms`, `heap`, `constraints`, `solver`, the three rule
   modules and the realm tables; the reader for ES5; the hazard corpus as
   tests. Off for everything else.
2. `phases`, `presence`, `answers`; the dynamic oracle; the coverage report on
   Acorn (`tests/dogfood/acorn-facts-report.mjs`).
3. Effects across a call, when the first consumer asks (Session B's entry
   proofs, or loop-invariant reads in #7994).

One PR per slice, each with its own issue id if the reviewers do not accept
slices 1 and 2 as one concern.

### Acceptance criteria

1. Hazard corpus: 0 contradicted. Every program the adversarial rounds of the
   prototype added is in it.
2. Dynamic oracle: 0 misses on the self-parse and all 23 corpus inputs.
3. Acorn with the corpus driver is not off. The report prints, weighted by
   executions of one warm self-parse and next to the ceiling above: reads
   proved own-present, resolved on the prototype, absent, unknown; receivers
   and values in the five classes of the table above, and numbers that are
   exact against numbers that may be `undefined`, with the sites that add the
   `undefined`; calls with one callee, split into program functions and
   built-ins; writes with a known receiver; fields
   per constructor by presence class; frozen values and the reads of them; per
   function: `this`, parameters and result. For every loss above 1 % of
   executions it names the rule or the imprecision and the site. These figures
   go into the plans of #7987, #7988, #7990 and Session B's layout issue
   before their code starts.
4. Analysis time on Acorn under 1 s on the CI box (the prototype of this
   revision reads and solves in about 0.5 s each on a loaded 4-core box,
   2026-12-15). For a test262-sized program the budget is 14 ms, which is 1 %
   of the 1,433 ms a 48-line program takes to compile on `c44cbb9c41` (warm
   median of 6, same box); all existing whole-program passes before lowering
   take 31 ms together. The budget goes to the initial heap and the solver's
   fixed cost, so both are built lazily and the report prints their time.
5. No emitted byte changes: JavaScript-environment and standalone output are
   identical with and without the analysis.
6. Code quality: one concern per module as in the two tables; no module over
   400 lines and no function over 60; the solver directory has no import of
   `typescript` and the reader no import of an unmigrated module; one rule per
   specification operation, shared by every syntax form that performs it (a
   write through `=`, `+=`, `++`, a pattern or a `for`-`in` head is one rule);
   every built-in summary is a table row, not code, and no built-in's
   properties are listed outside the catalog; both directories are added to
   `roots` in `scripts/compiler-boundaries.json` with one `files` row per
   module, and `node scripts/check-compiler-boundaries.mjs --mode inventory`
   passes before the push (CI runs it, the pre-push hook does not); the reader
   imports `ts` from `src/frontend/typescript.ts` only; fresh-context
   adversarial review recorded in the PR.

## Open questions for review

- The prototype of this revision is being built and attacked now
  (`.tmp/acorn-plan/facts-proto/`). Its coverage figures and the rules it
  needed beyond this text are added here before slice 1 starts. If Acorn stays
  off, or coverage of own-present reads is far below the ceiling, the plan is
  revised first.
- Sound or off is strict. Is a per-function off (the function's body uses a
  syntax kind without a rule, and everything it could touch is widened) needed
  before test262-sized programs get any facts? Not for Acorn; decided from the
  off reasons the report prints on the equivalence suite.
