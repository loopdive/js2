---
id: 10149
title: Keep the implicit realm evaluator reachable in object flow
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [9218, 9943, 10064]
---

## Reproduction

On 53a6195838 the first three tests in tests/issue-10064-vm-new-context.test.ts
trap in __js2wasm_realm_code. All three passed on 49da0005de. The runtime
calls the dispatcher from a lowered builtin. The source program can retain
its function object without calling it. Removing the body of such an entry
also loses the functions reached only through it.

## Implementation Plan

Use one selection rule for the dispatcher of the private vm module or
the entry script, shared with the existing realm target resolver.
Record its implicit call in src/ir/analysis/object-flow/source-index.ts
before deciding which functions never execute. Keep the ability to omit
unreachable functions, including unrelated declarations with the same name.
Exercise the original vm cases and verify that reachable and unused
functions are distinguished. Keep the normal checks for unsupported text,
isolation, generated source and runtime imports.

## Verification

On 53a6195838 the three runtime cases in the vm suite trapped and the
new callee control found no reachable function. With the change all 23
vm tests and all three reachability and initialization controls passed.
The original pinned Jest isError fixture passed the same 20 cases in
Node and standalone Wasm with a validated 9,129,491 byte module. This
covers one file of the Jest workload.

Type checking, formatting, import cycles and all source ratchets passed.
All 348 tests reported by six further suites passed in the combined
run. The Vitest worker timed out on a task update after reporting its
results, so that invocation returned a nonzero exit status.

## Integration on 2026-12-28

On 19fa546883, all three vm execution tests still trap and the callee
control fails. Reuse the expanded selection rule for the separate script
and library from the current compiler. The dispatcher name belongs with
its script name in the shared contract so the program layer never imports
the realm planner. All 23 vm tests and the four object-flow controls now
pass, including the library case with a nonterminal declaration.
