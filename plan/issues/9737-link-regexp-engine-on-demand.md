---
id: 9737
title: "Keep direct RegExp matchers in the program and link the interpreter only on demand"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: hard
task_type: feature
area: compiler
language_feature: regexp
goal: performance
related: [4237, 8988, 9140, 9736]
---

# Link the RegExp VM only where needed

The earlier Irregexp investigation (4237) proposed per-pattern compilation.
The direct matcher (8988) already emits native Wasm from a literal. On
1c6038f195275 a standalone /a+b/ test still carries __regex_run and the
class interpreter alongside its own matcher (66,960 bytes before wasm-opt).

## Implementation Plan

Use directPatternSteps and reserveDirectRegExpMatchers in native-regexp-vm.ts
to avoid reserving an interpreter for a closed set of direct patterns.
Keep the linear safety search where required, and the general interpreter
for dynamic construction or unsupported instructions. Preserve the existing
static artifact contract.

Give prepared-lowering.ts an optional separate link for standalone programs.
Move the matcher VM bodies into a second Wasm module using the final types
and actual references. Share the program's exception tag, globals and
allocator, including its memory on Linear. Connect entry points through a
private link table before running the start function. No JS matcher or
duplicate pattern compiler. Reuse the same instruction walker and encoder.

Check plain code, a direct literal, interpreted and mixed patterns, dynamic
construction, captures, global state and module start on both targets.
Verify valid binaries, output, absence of unused engine code, separate and
static linkage, and module sizes.

Extend matcher-steps.ts to compare a plain backreference directly in the
subject's UTF-16 data. Keep folding and code-point checks in the VM. Never
skip a retry based on a leading run if a later comparison can observe its
capture. Check against both the VM and native JavaScript.

## Result

The CLI and public compiler API offer separate and static links. Compiler
reservations identify the runtime code in both the checked and fast pipelines.
The common linker moves only the needed functions and shares their references
with the application. The linear rescue works without the backtracking VM.
The existing direct matcher now handles plain backreferences on both targets.

The local focused run passed 79 tests and 65 standalone RegExp Test262 cases.
The separate O4 build of marked matched Node on 11 of 11 HTML outputs on both
targets, with zero matches for the wrong seed. Binaryen omitted its unsupported
flatten pass on try_table. A companion may increase the combined size. For one
mixed WasmGC example before wasm-opt the static binary was 114,727 bytes and
the pair was 69,567 plus 50,140 bytes. This is a delivery choice, with no speed
claim for separating the files.
