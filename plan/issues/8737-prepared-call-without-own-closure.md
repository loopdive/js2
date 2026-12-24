---
id: 8737
title: "Prepared: a program without a function value refuses any call through a value"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: xs
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8591, 8539]
assignee: "ttraenkler/explicit-resource-management"
---

# A call through a value needs the dispatcher, with or without a closure

```ts
function big(f: any): any { return f(1); }
export function run(k: number): number { if (k < 0) return Number(big(k)); return k + 1; }
```

The Prepared path refused the whole program: "intrinsic callable js.closure.call:1 needs runtime function
materialization". The same happened to a `using` declaration in a script without a function value (#8591).

## Cause

`planNativeSourceClosureRequirements` planned the closure setup, which holds the call dispatcher, only for a program that
makes a closure or reads an argument count. A call through a value in any other program had nothing to call.

## Implementation Plan

Target structure: no new module. `planNativeSourceClosureRequirements` asks whether the program uses any callable of the
invocation family (`closureInvocationKind`), in place of its list of three kinds. A program that uses one and lacked the
setup was refused, so no program that compiles today changes.

An argument list (`Reflect.apply`, a spread) also needs the realm's built-in caller, which only top-level code installs.
Without it the program keeps a refusal by name (`native-invocation-requirements.ts`).

Acceptance: the programs of the test answer as node does; no program that compiled before changes its bytes.

## Result

The three programs above and in the test compile and answer as node does. A built-in called through a value in a program
without top-level code still ends at the run-time abort, since the realm's caller is not installed there.
