---
id: 9514
title: "A module that exports an object or a function goes through every back-end step"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: backend
goal: performance
related: [8773, 8871, 9024]
assignee: "ttraenkler/claude"
---

# A module that exports an object or a function goes through every back-end step

## Evidence

`finalizeInternalGcProgram` is the step in which a program's property reads get their shortcuts: fused reads, compact
records, slots by layout, calls with a lifted context. It works on both backends, and it returns the module unchanged as
soon as an exported variable holds a reference. Almost every library exports one: a function that is not proven to take
and return numbers only is exported as a variable that holds its object.

Acorn 8.15 as one file, which is what bundlers write, took 54 ms to parse its own source on linear memory
(2026-12-25, `-O4`, Node 25.9). The same code took 12.4 ms when a second file imported it and exported numbers only.

## Implementation Plan

The step may change how a value is stored only if no code outside can hand a value in. An exported variable cannot do
that. It shows what it holds, and a binding of a module is read-only for its importers. JavaScript sees an `externref`,
an `anyref` and an `eqref` alike, as #8773 checked for the exports that only JavaScript uses.

| Module | Change |
| --- | --- |
| `src/backend/wasmgc/program/closed-projection.ts` | an exported variable passes the boundary check, whatever its type |
| `src/backend/wasmgc/program/module-field-reads.ts` | an exported variable shares the properties its object's reads found, like any other |

The type of such an export changes from `externref` to the module's own carrier, `eqref`.

Not chosen: a second variable of type `externref` for each exported one, written along with it. It would keep the
type for other hosts that read the variable. No such host is known, and a reader on Wasmtime gets more from an `eqref`:
it can look at the object's fields without a conversion.

What still leaves a module as it is: an import, and an exported function or tag with a reference in its signature
that others than JavaScript may use.

**Acceptance criteria**

- A module that exports objects holds no conversion from or to `externref`. JavaScript reads the same values from it.
- No verdict changes in the module tests of test262.
- Quality: the check gets shorter.

## Result

`-O4`, Node 25.9, x64, 2026-12-25, fastest of 25 runs, against main `ed3a16921` (Acorn: with the open PRs 9310, 9340,
9345 and 9350 on both sides):

| Program, one file with exported objects | V8 | before | after |
| --- | ---: | ---: | ---: |
| Acorn 8.15 parses its own source, linear memory | 5.8 ms | 53.8 ms | 14.5 ms |
| Acorn, WasmGC | 5.8 ms | not measured | 15.6 ms |
| moment.js, 2,000 dates made, moved and printed, linear memory | 7.2 ms | 87.6 ms | 76.6 ms |
| moment.js, WasmGC | 7.2 ms | 150.5 ms | 85.6 ms |

- The second change took Acorn from 16.7 to 14.5 ms on linear memory and from 17.4 to 15.6 ms on WasmGC.
- Compiling takes 15 to 20 % longer for these programs, because the step runs now (moment.js on linear memory 32.5 →
  38.1 s). The raw modules of moment.js grow by 2 to 3 %.
- What JavaScript reads from 24 exported values of all kinds is the same as before, on both backends.
- The tests of #7829 and #7833 named the exported type and now name `eqref`. The scenario of #7997 (an object of a module
  variable that grows, is replaced, and gets getters that replace it) runs for an exported variable as well.
- test262, IR path, WasmGC: of the 160 tests in `language/module-code`, `language/import` and `language/export` that
  export something, 155 pass, and the other 5 do not on main either.

## Not covered

JavaScript could write to the `value` of an exported mutable variable. An importer of a module cannot do that, so the
compiler does not expect it: reads may go on with what they found before.
