---
id: 10900
title: LLVM refuses Acorn when no caller reads the result of a function that returns by a call
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/bench-speed
priority: high
horizon: s
feasibility: easy
task_type: bug
area: compiler
goal: npm-library-support
related: [10170, 10795, 10807]
---

## Problem

Since the benchmark refresh of 2027-01-01 03:17Z (run 53081142616, main at
ff657ff22f) every native and linear-memory row of Acorn on the website says
`failed`, plain and trained:

```
error: in function fn__module_init_closure_637.0 void (i32):
WebAssembly tail call requires caller and callee return types to match
```

The refresh at d6eb5b526 was fine. All callers of that function are direct and
none reads its result. LLVM's dead argument elimination therefore drops the
result of the `internal` function. The `musttail call` in it goes to a relay
whose result others still read, so it keeps its i64. The fault is in LLVM 18 and can hit any program with such
a function. A change of main between the two commits only exposed it in Acorn.

## Implementation Plan

- `src/native/webassembly/module-text.ts`: a function that returns a value and
  contains a `musttail call` gets the linkage `linkonce_odr hidden`. LLVM does
  not change the signature of a function that is not local, but still inlines a
  short one and drops it when nothing calls it. The cost: a long function with a
  single call is no longer inlined for that reason alone.
- All other functions stay `internal`.
- Test in `tests/issue-10170-llvm-optimizer.test.ts`: such a function beside one
  whose result is read, through the same relay. It fails with the message above
  without the change.
- The two places that write a `declare` line share `declaration` in
  `src/native/signature-text.ts`.
- Quality: one predicate beside the place that chooses the linkage for WebAssembly. No second
  pass over the module.

## Result

- Acorn builds again, plain and trained, linear and native. It concerns 124 of
  its 2,598 LLVM functions.
- Speed, x64 cloud box, 2027-01-01, native parser, 20 processes of 40 runs each
  in turn: median 8.80 ms, against 8.80 ms when only the one failing function
  gets the other linkage. The linear module has 1,375,955 bytes against
  1,376,958.
- There is no comparison with `internal` for all, because that does not build.
