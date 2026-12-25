# ADR-0023: Loop-carried SSA and guarded speculation in the IR

Status: Accepted (project-lead decision, 2026-12-02). No work package is
implemented yet.

Amends [ADR-0018](./0018-structured-ir-nested-buffers.md) (lifts its freeze on
SSA for loop-carried values) and the "does not transfer" table in
[compiler-design-lessons.md](../architecture/compiler-design-lessons.md)
(speculation is no longer excluded outright).

## Context

The goal is code as fast as an optimizing JIT produces, on the standalone
targets. The yardstick set by the project lead is Acorn: compiled Acorn parses
as fast as Acorn in V8's optimizing tier, or faster. Today it is 14 times
slower (104.6 ms against 7.5 ms per parse of its own 226 KB bundle,
`benchmarks/results/npm-compat-perf.json`, committed 2026-12-02, ordinary
pipeline). The program, its baseline profile and its order of work are in
[#7682](../../plan/issues/7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).

Three properties of the IR stand in the way today.

**1. Loop variables are not SSA values.** Under ADR-0018 a loop is a nested
instruction buffer and its carried state lives in mutable slots
(`slot.read` / `slot.write`). No IR analysis can therefore ask "what values
does `i` take?". The numeric proofs that exist match the TypeScript syntax
instead (`src/ir/analysis/loop-shape.ts`, `i32-slots.ts`,
`i32-coerced-locals.ts`, `static-numeric-range.ts`), so they depend on how the
source is spelled.

Measured on main `45c5c0b7`, 2026-12-02, Node 22.23.5, 4 cores, Prepared
standalone WasmGC path, mean of 200 runs after 50 warm-up runs. The program is
the iterative `mixed/fibonacci` benchmark (`benchmarks/suites/mixed.ts`); the
two rows differ only in the spelling of the loop increments:

| Loop increment | Counter storage | Time per run |
| -------------- | --------------- | ------------ |
| `i++`          | `i32`           | 0.166 ms     |
| `i = i + 1`    | `f64`           | 0.255 ms     |
| same code as JavaScript in V8 | | 0.19 to 0.20 ms |

The same run showed that `mixed/sieve` and `mixed/matrix-multiply` compile on
the Prepared path but trap at run time (`unreachable`), so array loops cannot
be measured there yet.

**2. Inlining and specialization are narrow.** `inline-small` accepts only a
single-block callee of at most 10 instructions with no `if`, loop, early
return or slot access in a nested buffer. `monomorphize` accepts only a callee
that never uses a parameter as an operand.

**3. Speculation was excluded.** The design notes ruled out guards that fall
back to a general path, so code whose type cannot be proven statically always
takes the general dynamic path.

## Decision

### A. Loop-carried values get SSA form

ADR-0018's clause "no new pass should rely on a phi-based CFG" is lifted for
values carried across loop iterations and across `if` joins. Nested buffers
remain the control-flow representation.

It is built in two steps, so that every step lands with a user:

1. **An SSA view over slots** (analysis only). For each `slot.read` it gives
   the reaching definition: a `slot.write` value, or a merge at a loop header
   or an `if` join. It walks the buffers through the shared traversal of
   ADR-0018. Its first user is an induction-variable and integer-range
   analysis on the IR that decides `i32` storage for counters, independent of
   source spelling.
2. **Materialization.** Slots with a single reaching definition are replaced
   by that value. Loop-carried values become explicit parameters of the loop
   instruction (structured SSA, region arguments), not a flattened block CFG:
   Wasm needs structured control flow on output, and the ADR-0018 traversal
   keeps working. This enables loop-invariant code motion, value numbering
   across iterations and bounds-check elimination as ordinary IR passes.
   Number slots are done
   ([#9053](../../plan/issues/9053-loop-parameters.md)), also where one `if`
   changes them ([#9191](../../plan/issues/9191-values-of-branches.md)). An
   `if` that changes several gives the value of one, the others stay slots. Loop-invariant code
   motion is done ([#9120](../../plan/issues/9120-hoist-loop-invariants.md)).

The syntax-matching numeric proofs are retired onto the IR analysis once it
covers them. Two mechanisms for the same proof do not stay.

### B. Guarded speculation is permitted where a static proof is impossible

A fact that cannot be proven statically (a type, an integer range, an object
shape, a call target) may be assumed, under these rules:

- **Static proof first.** Speculation is never used where analysis can prove
  the fact. It is not a substitute for analysis.
- **Guard plus a compiled general path.** Each assumption is checked by an
  explicit guard. When the guard fails, control transfers to the general
  version of the same code, compiled ahead of time into the same module
  ("deoptimization" here means this transfer). There is no interpreter tier,
  no recompilation at run time and no replacement of a running frame.
- **Transfer points are explicit.** A guard sits at a function entry, a loop
  entry or before the guarded operation, where the general path can take over
  with the values at hand. Both paths have identical observable behaviour.
- **Standalone only.** No host import is involved.
- **Bounded growth.** Each speculative version counts against a code-size
  budget, and a site gets at most one specialized version plus the general
  one unless a measurement justifies more.

### C. Inlining and specialization are widened

- `inline-small` accepts callees with nested buffers (`if`, loops) through a
  deep rename and slot migration, and callees with early returns through a
  labelled block. Size limits are set from measurements.
- `monomorphize` accepts callees that use their parameters, by re-inferring
  instruction result types under the narrowed parameter types.

## Work packages

The packages, their order and the measurement each is ranked by are kept in
[#7682](../../plan/issues/7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).
The first is
[#7683](../../plan/issues/7683-ir-slot-ssa-view-and-counter-narrowing.md): the
SSA view over slots with counter narrowing as its first user. The IR
code-quality rule applies to all of them.

## Consequences

- IR analyses stop depending on source spelling; a refactoring of user code
  no longer changes its speed class.
- The general dynamic path stays required and correct: it is what a failed
  guard falls back to.
- Code size grows where speculation is used; the budget in rule B bounds it.
- Passes written for ADR-0018 keep working; loop instructions gain parameters
  in package 3, which is a change to every pass that rewrites loops.
