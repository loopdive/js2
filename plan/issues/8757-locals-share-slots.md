---
id: 8757
title: "Prepared path: one Wasm local per IR value, V8 refuses a function above 50,000"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: backend
goal: ci-hardening
related: [466, 8748]
---

# #8757: Prepared path: one Wasm local per IR value, V8 refuses a function above 50,000

`test/built-ins/Temporal/Duration/infinity-throws-rangeerror.js` compiles and V8 refuses the module: `Compiling function
"__module_init_chunk_12" failed: local count too large`. The file holds one statement, `const tests = [ … ]`, with about
100 calls in nested arrays. Module init is split only between statements, and the IR lowering gives every value that
needs a local its own one (`allocLocalForInstr` in `src/ir/lower-generic.ts`). Nothing gives a local free again; #466 did
that for the old path only. By text search 12 Temporal files have this form.

## Implementation Plan

### Where

One pure function over one body, `shareLocals` in `src/wasm/physical/shared-locals.ts`. Nothing in it is about GC, so
the linear backend can call it later. It reads one function alone and is deterministic, so a library's body stays
equal to the program's (#8664). It runs at the end of every way through `finalizeInternalGcProgram`
(`shareLocalsAndProfile`), because five of the steps before add locals of their own. The allocation in
`lower-generic.ts` is the wrong place: it runs before the emission order of the values is known, and it would miss those
later locals.

Steps that look at a local's slot must run before it. Checked, step by step:

- `passReceiverArguments` asks whether the receiver's local is written once, so it runs before. The first version ran it
  after: the callers of a predicate lost their inlined copy as soon as a later local took the receiver's slot, with right
  answers (found by the review of PR 8712). `tests/issue-8080-prepared-predicate-regions.test.ts` pins the copies.
- `fusePropertyReads` and the steps in it ask for single reads and writes of a local. All of them run before.
- The property-read profile runs after. It copies the fast read with locals of its own and takes the receiver from the
  `local.get` at the call, whatever slot that names. Its fingerprint must be of the shared form, which is what is emitted.
- The encoder only groups the locals by type. The peephole pass belongs to the old direct path (`src/codegen/index.ts`).

A shared slot keeps the name of its first local, so later uses of it have a misleading name in a WAT dump.

### Rule

A local can share its slot when its **first access is a write** and **every other access follows that write in the same
instruction list or in a list nested below it**. All other locals keep their own slot. This one rule covers:

- the default value: such a local never shows it;
- non-nullable references: the write stands in the same or an enclosing block, which is what Wasm validation asks for;
- `try`: a write in the body and a read in the catch stand in separate lists, so the local keeps its slot;
- loops around the write: the write runs again before every read, so nothing passes from one round to the next.

The lifetime runs from the write to the last access. A loop **below** the write that uses the local extends it to the
end of that loop, with nested loops the outermost one. Lifetimes in the order of the text are then enough: every other
jump goes forward. Locals of the same type (kind and type index) whose lifetimes do not overlap get one slot, in one
linear pass.

An instruction list with several parents has one text for all of them, so its locals keep their slots.

### Guarantee

The same input body gives the same output body, whatever else the module holds: the pass reads one function, its parameter
count and its locals. A library's function can therefore be finished alone, before any program exists (#8635, #8759). "The
same body" includes which nested lists are one shared array: a copy without that sharing is equally correct but may share
more slots, so store the result, not the input. Type indices only have to stay distinct, not equal.

### Reuse

`isLocalAccess`, `walkChildren`, `rewriteChildren` and `walkInstructionDag` from `src/wasm/model/instruction-walk.ts`. An
instruction kind with nested lists that `rewriteChildren` does not know fails to type-check there. No change to the
lowering and no special case for array literals.

### Acceptance criteria

- The Temporal file above compiles and V8 accepts it (on the Temporal branch, see Results).
- `tests/issue-8757-*.test.ts` reproduces the refusal without Temporal and fails without the pass.
- Unit tests that run the function before and after, per rule: default value, nested loops below the write, loop around
  it, branch arms, `try`, shared list, two types, non-nullable reference. Breaking a rule turns one of them red.
- Running, not bytes: the related test files and the current edition (ES5) have the same verdicts as main.
- Numbers before and after: locals per function, module bytes, time of the pass, V8's own compile time.
- Quality: one module, one rule, no option to turn it off.

## Results

Measured 2026-12-23, main 9a75728c without and with this change.

| Program | Locals, whole module | Largest function | Module bytes |
| --- | --- | --- | --- |
| `Temporal/PlainTime/prototype/add/name.js` with the library | 31,264 → 3,702 | 1,777 → 37 | 1,197,254 → 1,141,890 |
| `language/expressions/addition/S11.6.1_A1.js` | 1,838 → 540 | 237 → 23 | 112,578 → 111,596 |
| Array literal, 120 rows of 10 calls | not counted | 1,561 → 130 | 149,862 → 145,272 |

All three with the options of the Test262 runner.

**Engine.** `WebAssembly.compile` of the first module alone, V8 of Node 25, whole module at once, each run in its own
process, 3 runs, range:

| V8 compiler | Peak memory added | Wall time |
| --- | --- | --- |
| baseline | 251 to 281 MB → 18 to 19 MB | 144 to 171 ms → 38 to 44 ms |
| optimizing only | 875 to 933 MB → 806 to 811 MB | 6.8 to 7.0 s → 6.2 to 6.8 s |

**Compiler.** The pass takes about 0.12 s of a 37 s compile of that file (3 runs) and 6 to 20 ms on small programs.

**Behaviour**

- 300 Test262 files, compiled with the runner's options and run, V8 compiling every function at once: the same outcome for
  all 300 (132 return, 58 throw, 110 are refused by the compiler and did not run).
- The 805 programs of `tests/fixtures/prepared-proving-programs.json`, compiled and run, exports called: no difference.
  319 of them end with a throw during module init. For those the run compares that they throw, not the thrown value.

**The Temporal files of this issue** cannot be compiled on main yet: `super(...args)` in `temporalHelpers.js` is refused
first (#8167, PR 8575). Session K ran the 12 unmodified files `infinity-throws-rangeerror.js` and
`negative-infinity-throws-rangeerror.js` on main 8e1356a6b6 with the open Temporal PRs (2026-12-23, one run each):

| Files under `Temporal/` | before | after | Peak memory after | Module |
| --- | --- | --- | --- | --- |
| Duration | 2 refused, "local count too large" | 2 pass | 6.5 and 6.6 GB | 8.05 → 7.16 MB |
| PlainDateTime | 2 killed, out of memory | 2 pass | 5.9 and 5.5 GB | not known → 6.60 MB |
| PlainTime | 2 killed, out of memory (13.7 GB) | 2 pass | 5.6 and 5.7 GB | not known → 6.16 MB |
| PlainDate, PlainMonthDay, PlainYearMonth | 6 pass | 6 pass | 5.2 to 5.8 GB | 6.41 → 5.72 MB |

The engine alone, for the PlainTime file: running module init was stopped at 12.6 GB before and takes 0.19 s and 0.28 GB
after, also with V8's baseline compiler only.
