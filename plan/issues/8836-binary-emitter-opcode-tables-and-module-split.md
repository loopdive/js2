---
id: 8836
title: "Binary emitter: opcode tables instead of 250 switch arms, one module per concern"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: low
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: refactor
area: emit
sprint: current
goal: architecture
parent: 8177
assignee: ttraenkler/claude-ir-structure
related: [8447, 8454]
---

# Binary emitter: opcode tables instead of 250 switch arms, one module per concern

Clean-up from the line census of 2026-12-23 (main c0a2f926d). No behaviour change: the emitted bytes are identical.

## Problem

Measured on main bbe647139 (2026-12-23):

- `src/emit/binary.ts` is one file of 2,331 lines that mixes four concerns: module sections, type encoding,
  instruction encoding, and the emit-time index checks with their module-level state.
- `encodeInstr` is 1,132 lines: a switch with 248 arms. A script that normalises the arm bodies finds that 199 of
  them differ only in the opcode constant: 89 write one opcode byte, 13 an opcode and a memory operand, 74 a SIMD
  opcode (52 bare, 14 with a lane, 8 with a memory operand), 5 a GC opcode, and 18 fall into eight small groups
  (`local.*`, `call`/`return_call`/`ref.func`, `global.*`, …).
- `emitBinaryWithSourceMapUnguarded` is 374 lines: every section of the module inline, one after the other.
- `encodeExport` takes a parameter it never reads (`_numImportFuncs`).

No open pull request touches `src/emit` (file lists of the 146 open non-draft PRs, GitHub API, 2026-12-23).

## Implementation Plan

Target structure, all in `src/emit/`:

| Module | Concern |
|---|---|
| `binary.ts` | entry points, one function per module section, function bodies |
| `instr-encoding.ts` | `encodeInstr`, block types, instruction arrays and their shared-array cache |
| `opcode-tables.ts` | the opcode of every instruction that needs no arm of its own |
| `type-encoding.ts` | type definitions, value types, local groups |
| `index-validation.ts` | the #2043 emit-time index checks and their context |
| `index-resolution.ts` | handle → final index, relocations, the body recording scope |

- The moved code is moved verbatim. State that several modules read (`valCtx`, `layout`, `relocationSink`,
  `bodyRecording`) is exported as a live binding from the module that owns it and written only through that
  module's setter, so no reader changes.
- `opcode-tables.ts` holds one typed table (`OPCODE`: a byte, or a fixed byte sequence) and `writeOpcode`. An
  instruction without immediates has no arm: it reaches the `default` of `encodeInstr`. That call compiles only for
  ops whose `Instr` variant has no field besides `op` and `sourcePos` (`BareOp`) and that the table lists, so a new
  `Instr` variant can neither be skipped nor lose its immediates. This replaces the old `never` default.
- Arms that write the same immediates share one arm with several labels and take the opcode from the table.
- `emitBinaryWithSourceMapUnguarded` calls one function per section; each section body is unchanged apart from an
  early return instead of a wrapping `if`. The `JS2WASM_EMIT_DUMP` debugging output moves to `dumpFunctionFrames`.
- `encodeTypeDef` loses two pairs of identical branches.
- Remove the dead parameter of `encodeExport`.
- `binary.ts` keeps re-exporting what callers import from it (`encodeInstr`, `encodeValType`, …): 208 test files
  import this module.

Acceptance:

1. Byte identity against main on the Prepared path and on the ordinary pipeline.
2. Every instruction kind encodes to the same bytes as on main, checked one by one, including the error for an
   unknown op.
3. No slowdown of instruction encoding.
4. Code quality: no function over 300 lines in `src/emit` that was not over before, no file over 800 lines among
   the touched ones, no budget grant, no duplicated arm bodies that a table or a shared arm can express.

## Result

| | main bbe647139 | this change |
|---|---:|---:|
| `binary.ts` | 2,331 lines | 681 lines |
| the six modules together | 2,331 | 1,822 |
| `src/emit` | 4,776 | 4,267 |
| `encodeInstr` | 1,132 lines, 248 arms | 267 lines, 31 arms with 81 labels, 238 table rows |
| `emitBinaryWithSourceMapUnguarded` | 374 lines | 25 lines; largest section function 73 |

Counted with `wc -l` and `awk '/^export function encodeInstr\(/,/^}/'` on 2026-12-23.

Checks (2026-12-23, Node 22.23). The identity checks were run against main bbe647139 and again, after merging
main, against afad5106f:

- `scripts/prepared-byte-identity.mts`: 805 of 805 programs equal (761 compile, 43 refuse, 1 throws, as on main).
- Ordinary pipeline (`hybrid-identity.mts`, the #8177 comparison tool): 813 of 813 lines equal.
- One instruction per kind, encoded on main and on this branch with the same operands: all 248 kinds equal, and
  the same error text for an unknown op and for a `try_table` clause without a tag.
- Speed of the real emit phase: compiling `node_modules/acorn/dist/acorn.mjs` (2,726,681 bytes of Wasm) five times
  per process and reading the `emit-binary` phase of `JS2WASM_COMPILE_PROFILE`, two processes each, alternating:
  main 220.0 and 222.1 ms best (232.1 and 238.1 median), this branch 203.5 and 204.9 ms best (221.5 and 222.3
  median).
- Micro-benchmark, 200,000 calls of `encodeInstr` per kind with validation unarmed, old and new file in one
  process: `local.get`, `local.set`, `i32.add`, `struct.get` 0.65 to 0.85 of main, `i32.const` 1.02, a mix of the
  five most common kinds 1.02, `call` alone 1.36. The `call` figure does not come from the table (a constant
  opcode gives the same) and does not show in the real emit phase above; its cause is not found.
- Tests: the 106 test files that use the emitter directly ran on the first version of this change; the 33 with a
  failing case were re-run on main and on the final tree: 221 cases, no difference (50 fail on both under Node 22).
  The 20 emitter test files re-run on the final tree fail only the 6 cases of
  `tests/issue-3525-emitted-physical-plan-observation.test.ts` that fail on main too.
- Typecheck, lint, format and the source gates pass without a grant.

## Adversarial review

Fresh-context review of the first version (2026-12-23). It confirmed byte, relocation and error-text identity with
its own harness (53,130 cases over all 248 ops, 30 operand variants, four emit modes), an acyclic import graph and
correct state handling. Findings and what was done:

- The `default` arm would have accepted a new instruction with operands as soon as it had a table row: fixed with
  `BareOp`; removing an arm now fails the typecheck (tried with `i32.const`).
- "No slowdown" did not reproduce in its harness: re-measured on the real emit phase and per kind, figures above.
  Its harness called through the module namespace object, which penalises the re-exported function.
- Wrong figures in this file (lines and labels of `encodeInstr`, "250 arms"): re-measured.
- Sibling arms that still differed by a constant (`struct.get`/`struct.set`, `br`/`br_if`/`rethrow`, the helpers
  for `call`, `local.*`, `global.*`): all share one arm and the table now.
- Unused import, needless re-exports and exports, narrating one-line comments, a stale comment, two dropped
  comments, wrapping `if` blocks, the bare block in `emitNameSection`, the duplicated dump condition, identical
  branches in `encodeTypeDef`, two tables that could overlap: fixed.
- After the review, merging main (afad5106f) tripped the new check once: #8731 gave `return` a marker field
  (`properTail`) that is not encoded. `return` has its own arm with that reason.
- Not done: moving `BodyRecordingContext` out of `index-resolution.ts`. `relocationsFor` there decides from the
  recording scope whether an index immediate is relocatable, and `instr-encoding.ts` imports that module, so the
  scope cannot live in `instr-encoding.ts` without an import cycle.
