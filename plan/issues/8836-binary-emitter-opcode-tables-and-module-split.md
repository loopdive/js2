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
- `opcode-tables.ts` holds two typed tables (`SINGLE_BYTE_OPCODE`, `MULTI_BYTE_OPCODE`) and `writeOpcode`. An
  instruction without immediates has no arm: it reaches the `default` of `encodeInstr`, whose call only compiles
  when the op is in a table, so the exhaustiveness check of the old `never` default is kept. Arms that share their
  immediates share one arm with several labels.
- The five hottest instructions (`local.get/set/tee`, `call`, `global.get`) keep a constant opcode and share their
  body through three small helpers; a table lookup there measured 5 to 10 % slower.
- `emitBinaryWithSourceMapUnguarded` calls one function per section; each section body is unchanged.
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
| `binary.ts` | 2,331 lines | 707 lines |
| the six modules together | 2,331 | 1,871 |
| `src/emit` | 4,776 | 4,316 |
| `encodeInstr` | 1,132 lines, 248 arms | 316 lines, 92 labels |
| `emitBinaryWithSourceMapUnguarded` | 374 lines | 25 lines; largest section function 103 |

Checks (2026-12-23, against main bbe647139):

- `scripts/prepared-byte-identity.mts`: 805 of 805 programs equal (761 compile, 43 refuse, 1 throws, as on main).
- Ordinary pipeline (`hybrid-identity.mts`, the #8177 comparison tool): 813 of 813 lines equal.
- One instruction per kind, encoded on main and on this branch with the same operands: all 248 kinds equal, and
  the same error text for an unknown op and for a `try_table` clause without a tag.
- Encoding 200,000 instructions of a typical mix (40 runs after warm-up, three rounds, Node 22): main 14.5 ms
  best, 16.1 to 18.9 ms median; this branch 14.4 ms best, 16.1 to 17.5 ms median.
- Typecheck, lint, format and the source gates pass without a grant.

Tests: `tests/emit-encodeinstr-failloud.test.ts` covers the unknown-op error and the value-type encoder;
`tests/issue-3525-recursive-source-map-offsets.test.ts`, `tests/issue-1916-symbolic-func-refs.test.ts` and
`tests/issue-4420-emitted-binary-validation.test.ts` cover source-map offsets, handle resolution and the emitter
compiled by itself.
