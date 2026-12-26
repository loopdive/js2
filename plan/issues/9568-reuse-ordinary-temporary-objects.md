---
id: 9568
title: "Reuse the memory of ordinary objects that nothing keeps, too"
status: done
completed: 2026-12-26
created: 2026-12-25
updated: 2026-12-26
priority: high
horizon: s
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8381
related: [9205, 9445]
assignee: "ttraenkler/claude-acorn-memory"
# 2026-12-25: a new IR operation needs a line in the instruction union, the builder, the dispatch and the dependency
# table, and the new `temporaryConstructions` one where the facts are handed on. The code that does something lies in
# the linear backend and in `object-instructions.ts`.
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/builder.ts
  - src/ir/runtime/verify.ts
  - src/ir/prepared-program/program-source.ts
  - src/ir/from-ast.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
func-budget-allow:
  - src/ir/lower-generic.ts::lowerIrFunctionBody
---

# Reuse the memory of ordinary objects that nothing keeps, too

## Problem

[9205](9205-objects-nothing-keeps.md) gives back the memory of instances that nothing keeps, but only of those that are
structs. Since [9445](9445-speed-train-2.md) a program has no structs where most accesses are of general objects. Acorn is
such a program: structs cost it 1.7 times the time. So it lost the 5 % less memory that 9205 had given it.

## Implementation Plan

The proof (`src/ir/analysis/object-flow/temporaries.ts`) says how an instance is used, not how it is stored. For structs
`sealed-layouts.ts` has ruled out what the proof cannot follow; now it asks for that itself: every prototype of the
instance must be known, and none of them a special object or in the hands of code outside the program.

- **Facts**: `sealedFacts` asks it about all instances of the program's constructors, and `temporaryConstructions` names
  the `new` expressions whose every result is one of them. `programObjectFacts` gives that set also where structs are not
  worth it. Only linear memory gets it, so WasmGC output does not change.
- **Mark**: `new` allocates in a helper of the runtime, so the mark cannot be on the allocation, as it is for a struct.
  It is an operation of its own behind `dyn.construct`: `object.temporary`, in the IR and in the neutral program. It has
  no result and touches no memory.
- **Reuse**, linear only: the operation keeps the address in a local, by the same path as a marked `record.new`, and the
  one exit of the function gives the block back. That happens only where the block is a compact record
  (`compact-record-storage.ts`, now with the role `object`) whose properties are still in it: with a property table, a
  key's cache can refer to the object. What else `new` may give has another type and stays.

Reused: the free lists, the exit code and the clearing by regions of 9205, `FunctionLocals.temporary`. The cases of 9205's
test are shared with the new one (`tests/helpers/temporary-objects.ts`).

Acceptance: no second proof and no second list; the cases of 9205 answer the same with ordinary objects; a proof that
calls every object temporary makes the test fail; WasmGC output byte-identical; Acorn's trees, memory and time measured.

## Result

Measured on 2026-12-26 against main at c1943e2d2, linear memory, Node 22:

- Acorn parsing its own 230 kB in one call: 6,683,160 to 6,089,040 bytes, 8.9 % less. Median time 23.3 and 23.4 ms,
  minimum 22.2 and 22.3 ms, which is no difference. 23 of 23 syntax trees exact.
- WasmGC: 805 programs and Acorn byte-identical.

Measured on 2026-12-25 against `claude/train-speed-2` at aedcbb7a7, which is on main since:

- The 24 programs of `benchmarks/suites` on linear memory: byte-identical, as none makes such an object.
- A recursion of two million calls that each make one ordinary object stays below 2 MB.
- Random checks: 5,275 programs in which each object that the proof calls temporary is destroyed when its function ends,
  and 1,052 on linear memory with structs switched off. No wrong answer. With a proof that calls every object temporary,
  16 of 51 runs of the latter kind fail.

Not covered: in a program with a `class`, ordinary objects had a property table from the start in every case tried, so they
stay as before. The same goes for programs with a `Proxy`, and for `new` with a spread argument, which gets no mark.

## Review

A reviewer with fresh context ran attack programs, 378 random ones among them, against Node and found no wrong answer, but
showed that the proof was wrong for an instance whose prototype the analysis does not know: a setter there can store `this`.
Only the check for a property table kept the memory from being reused. Now the proof refuses such instances, and three
programs like that are among the shared cases. Acorn's numbers are the same after it.

Also fixed: the outdated precondition in `temporaries.ts`, the unused `SealedLayouts.sealed`, the comments on
`giveBackObject` and on the effect of the mark, and what is said to be not covered. Not changed: `areWorthStructs` answers
one question for its one caller, whether to make structs, and its comment says so.
