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
depends_on: []
related: [7981, 7354, 743]
assignee: "ttraenkler/claude-perf"
---

# #7985 — Whole-program facts about constructors, fields and callees

Child 4b of [#7682](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).
It is the analysis both lanes ask: Session B's receiver layouts ask which
constructor made an object and which keys it owns; the typed function bodies
of the Claude lane ask what kind a value has and which function a call reaches.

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

No fact coverage figure exists yet: the first deliverable of this issue is the
tool that measures it (acceptance criterion 3). Until then, the read, write
and call counts above are upper bounds, not yields.

## Implementation Plan

### What is computed

A whole-program value-flow analysis: for every expression, the set of values
it may hold; for every object, what its properties may hold; for every call,
which functions it may reach. It is the standard inclusion-based points-to
analysis with the call graph built on the fly, made strict enough for a
compiler to rely on: whatever it does not understand becomes "anything".

**Abstract values.** A value fact is a set of atoms:

| Atom | Stands for | Example |
| --- | --- | --- |
| a primitive kind | every value of that kind | `number`, `string`, `undefined` |
| `fn(F)` | the function objects made by function-like `F` | the `Parser` function |
| `proto(F)` | the object first stored in `F.prototype` | `Parser.prototype` |
| `inst(F)` | every object made by `new` with constructor `F` | every parser |
| `obj(site)` | the objects made at a literal or a modelled built-in call | `[]`, `{}`, `Object.create(null)` at line 276 |
| `realm(name)` | a built-in object | `Object.prototype` |
| `any` | unknown | a value read from an escaped object |

An atom is a **singleton** when its creation site runs at most once (a
top-level statement outside a loop).

**Heap.** Per abstract object and property name: the set of values written
there, and whether a getter or setter may be installed. One extra cell per
object stands for all keys of computed accesses with an unknown key. A read
walks the abstract prototype chain. Variables are one cell per binding. The
heap is flow-insensitive: it does not order writes.

**Escape.** An abstract object that reaches an operation without a rule is
marked escaped: all its properties hold `any`, its prototype may change, and if
it is a function it may be called with any receiver and arguments. A
constructor is **closed** when none of `fn(F)`, `proto(F)`, `inst(F)` is
escaped. `eval`, `new Function` and `with` switch the analysis off for the
whole program: it then returns no facts.

**Phases.** A function is _start-up reachable_ when the call graph can reach
it from a module's top-level code. A property is **frozen after start-up**
when its only write is one top-level statement outside a loop, on a singleton
object, and the object does not escape. A read of it in a function that is not
start-up reachable sees that one value.

### The facts (the contract with Session B)

Session B asked for four separate properties
([comment](https://github.com/loopdive/js2/pull/7526#issuecomment-7740554471)).
Each is its own answer; none implies another.

| Family | Question | Holds when |
| --- | --- | --- |
| **Constructor identity** | Which function-like made this object, and is the set of its constructions known? | every receiver atom is `inst(F)` for one `F`; `F` is closed |
| **Descriptor stability** | Is `k` an own data property of every such object for its whole life? | `k` is written on `this` on every path of `F`'s body; no `delete`, no accessor definition and no unknown-key write may reach `inst(F)`; `F.prototype` is never reassigned and no instance's prototype changes |
| **Value kind** | Which kinds may the property hold? | the union of every value written to that cell, plus `undefined` unless the write is proved to come before any read |
| **Value stability** | Does the property keep one value? | frozen after start-up (above), for example a prototype method or a token type |
| **Callable identity** | Which function does this call run? | the callee expression holds exactly one `fn(G)`; for a method call, the read resolves to a frozen prototype member and no instance owns the name |
| **Effects across re-entry** | Which facts can a call change? | per function, transitively: the `(constructor, field)` cells it may write, whether it may add, delete or redefine a key, and whether it may reach unknown code |

A read site answers with exactly one of the three cases Session B named, or
`unknown`:

1. **own data** of constructor `F`, field `k`;
2. **resolved on the immediate prototype**: data with a stable value, or an
   accessor with one known getter; requires that no instance owns `k`;
3. **absent**: no object on the chain has `k`.

A layout that reads at a fixed position without a check may rely on families
1 and 2 only. Where they do not hold, Session B's guarded slots apply, with the
operation-local fallback agreed on the coordination thread. The typed entry of
a function (`this`, parameters and result as kinds or constructors, and whether
every caller is known) is derived from the same value facts; its use is
#7988 (direct calls and typed entries).

Two things the facts never say: that a hit in one of #7981's slots proves which
object holds the property, and that a property name means the same on two
unrelated objects. Every fact is about abstract objects, never about a name
alone.

### Where it lives

AST-level, before lowering. The Prepared path already plans this way: the
unit type map, the call graph, direct calls and closure invocations are
whole-program tables keyed by syntax nodes, computed in
`prepareIrProgramSources` (`src/ir/program-source.ts`) before any unit is
lowered. Signatures are fixed there, so a fact that types a function entry
must exist at that point. An analysis on lowered IR would come too late for
that and would lose its keys whenever a unit is lowered again after a refusal
(`abortBodies.lower` in `src/ir/program-source-units.ts`). Flow-sensitive
facts inside one function stay where they are, on SSA values in `knownKinds`
(`src/ir/program/dynamic-value-chains.ts`); this analysis seeds them.

| Module (new, under `src/ir/analysis/program-facts/`) | Concern |
| --- | --- |
| `values.ts` | atoms, value sets, join, the size cap that widens to `any` |
| `heap.ts` | abstract objects, property cells, prototype links, escape marking |
| `solver.ts` | worklist over flow edges, and rules that fire again when a receiver set grows (member read, member write, call) |
| `from-ast/bindings.ts`, `members.ts`, `calls.ts`, `functions.ts`, `literals.ts`, `operators.ts`, `control.ts` | constraint generation, one module per syntax family; a node kind without a rule escapes its operands and yields `any` |
| `builtins.ts` | summaries of built-in members, as a table; a member without a summary escapes its receiver and arguments |
| `phases.ts` | start-up reachability and frozen properties |
| `constructors.ts`, `sites.ts`, `entries.ts` | the answers above, derived from the solved heap |
| `index.ts` | `buildProgramFacts(sourceFiles, identity, callGraph): ProgramFacts` |

Changed: `src/ir/program-source.ts` (one call, and `facts` on
`SourceUnitLowering`). No lowering or legalization arm changes in this issue:
it is inert, like the ownership analysis was when it landed (ADR-0014).

It reuses `src/ir/analysis/ast-scope.ts` for scopes and bindings and the
identity context for units and imports. It asks neither the type checker nor
any module under `src/codegen/`.

It makes three existing pieces redundant, each removed by the consumer that
replaces it, not here:

- `src/ir/analysis/prototype-method-targets.ts` (a syntactic guess that a
  run-time guard confirms) → callable identity, in #7988;
- the name-based call resolution in `prepareSourceDirectCalls` for calls the
  facts resolve → #7988;
- on the legacy pipeline, `src/ir/fnctor-*.ts` (6,808 lines, a fixpoint of
  field slots over `propagate.ts`'s lattice): not touched; it stays the legacy
  compiler's and is retired with it.

### What is modelled first

Only what Acorn and the corpus driver need, each with the count above:

- bindings, assignments, returns, closures and captured variables;
- named reads, writes and calls; computed ones with a constant key; computed
  ones with an unknown key as reads or writes of every cell of the receiver;
- `new F(...)`, `new this(...)`, `this`, `.call` with an explicit receiver;
- `X.prototype.m = …` directly and through an alias, which needs no special
  rule: the alias is a variable that holds `proto(X)`;
- object and array literals, `Object.create(null)`,
  `Object.defineProperties(target, literal)` with getters, `Object.keys`,
  `for`-`in` (the key is an unknown string), `delete`;
- `throw` and `catch` (every thrown value reaches every `catch` binding);
- an object in a position that converts to a primitive calls its `toString`
  and `valueOf`;
- values that leave through an export or come in through an export's
  parameter: one pool, so a value handed out can come back;
- the built-in members Acorn calls, from the list in
  `.tmp/acorn-plan/c/builtin-members-map.md` (in progress).

Everything else escapes until a compile run shows that its yield is worth a
rule: classes and `super`, `apply` and `bind`, `arguments` aliasing (the one
function that uses it gets `any` parameters), generators and async functions,
Proxy and Reflect, symbols other than a well-known symbol named directly.

### How soundness is checked

1. **Unit tests** on small programs, one per rule and one per hazard. Session
   B's two controls are among them: `delete p.pos` exposes a string-valued
   `P.prototype.pos` (the read must answer `unknown`, not `number`); a write
   of another kind to an existing field widens its kind.
2. **A dynamic oracle.** Acorn's source is instrumented to record, at every
   member read, write, call and `new` it executes on the 23 corpus inputs, the
   actual receiver constructor, value kind and callee. Every record must be
   contained in the static fact for that site. One counterexample fails the
   test. This cannot prove soundness; it finds its absence on the workload.
3. **Checked builds, in the consumers.** A consumer that uses a fact can emit
   an assertion of it. #7988 and #7987 run the Acorn corpus, the equivalence
   suite and a scoped test262 sample in that mode before release.

### Slices

1. `values`, `heap`, `solver`, the `from-ast` modules for the list above,
   `builtins`; unit tests.
2. `phases`, `constructors`, `sites`, `entries`; the dynamic oracle and the
   coverage report on Acorn.
3. Effects across re-entry, when the first consumer asks (Session B's entry
   proofs or loop-invariant reads in #7682 child 8).

Slices 1 and 2 are one PR if the reviewers agree it reads as one concern;
otherwise slice 2 gets its own id.

### Acceptance criteria

1. On Acorn with the corpus driver, `Parser`, `TokenType`, `Position`,
   `SourceLocation`, `Scope`, `TokContext`, `DestructuringErrors`,
   `RegExpValidationState` and `BranchID` are closed, or the report names the
   site that opens each one and the plan is revised before any consumer starts.
   `Node` is expected to stay open: the driver reads its objects with
   `Object.keys` and unknown keys.
2. The dynamic oracle passes on all 23 corpus inputs and both public API
   cases.
3. A report (`tests/dogfood/acorn-facts-report.mjs`) prints, weighted by the
   executions per parse above: reads answered own data, prototype, absent,
   unknown; calls with one known callee; receivers with one constructor; writes
   with a known receiver constructor; values with one kind. These figures go
   into the plans of #7987, #7988 and Session B's layout issue before their
   code starts.
4. The analysis of the Acorn program takes under 1 s on the CI box (estimate:
   6,266 lines, 354 functions), and the compile time of the test262 sample
   does not change by more than 1 %.
5. No emitted byte changes: gc and standalone output are identical with and
   without the analysis.
6. Code quality: one concern per module as in the table; no module over 400
   lines and no function over 60; no rule duplicated between syntax families;
   a node kind or built-in without a rule takes the one shared escape path;
   boundary entries for the new directory; fresh-context adversarial review
   recorded in the PR.

## Open questions for review

- Is `ast-scope.ts` enough to resolve every binding Acorn and the driver use
  across the two modules, or does the analysis need the identity context's
  import resolver for more than function declarations?
- Does the corpus driver's `slots[handle][slots[key]]` (an unknown-key read on
  whatever a parse returned) reach `fn(Node)` through `constructor`, and from
  there anything that opens `Parser`? Expected: no path, since nothing
  reachable from a `Node` refers to a parser.
- Is "written on every path of the constructor's body" strong enough for
  descriptor stability when the constructor calls a method on `this` before a
  later field is written (`Parser` calls `this.enterScope` before it writes
  `regexpState`)? Proposed: the layout may reserve the slot with `undefined`
  when no operation that can tell "absent" from "`undefined`" (`in`,
  `hasOwnProperty`, enumeration, a prototype holding the same name) reaches the
  constructor's instances.
