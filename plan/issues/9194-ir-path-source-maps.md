---
id: 9194
title: "Source maps on the IR path, for WasmGC and linear memory, also after wasm-opt"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
related: [8838, 8896, 8980, 9177]
depends_on: []
assignee: "ttraenkler/source-maps"
origin: "Project lead, 2026-12-25: source maps must work with the IR"
loc-budget-allow:
  # 2026-12-25: the option reaches wasm-opt and its map comes back (compiler.ts); one import (ir-inline.ts).
  - src/compiler.ts
  - src/ir/core/nodes.ts
  - src/codegen/ir-inline.ts
  - src/optimize.ts
  - src/test262/test262-prepared-entry.ts
func-budget-allow:
  # 2026-12-25: the two emitters of this closure, instructions and terminators, hand their site to the emitted code.
  # The work itself is in src/ir/lowering/instruction-positions.ts.
  - src/ir/lower-generic.ts::lowerIrFunctionBody
---

# #9194 — Source maps on the IR path

## Problem

`compile(source, { ir: true, sourceMap: true })` was refused, so the old direct codegen had to stay for this option.
The old path is no model either (main `41d010ca3`, 2026-12-25): it maps nothing in functions its own IR overlay
compiles (a file of number functions got 0 segments), statement starts elsewhere, and with `-O` it returned the map of
the binary before wasm-opt.

## Implementation Plan

**Where positions come from.** The IR already has them: the lowering trace (#8838) gives each instruction and
terminator its `site` for the annotated IR text. A compile with a source map turns that trace on.

**How they survive.** Each emitted instruction carries its place as a *symbol* property, `SOURCE_POS`
(`src/wasm/model/instructions.ts`), which replaces the string property `sourcePos` of the old path.

- A copy made with a spread keeps it, so passes that move, copy and inline code need no change.
- `JSON.stringify`, `Object.keys` and structural comparison do not see it, so a pass decides the same with and without
  a map. That is what keeps the code identical. The refusals "positioned code is not optimized" in the WasmGC program
  passes go away.
- A pass that builds a new instruction for an old one uses `atPosition`. Code shared by several places (outlined
  failure arms) has none; the call that replaces it has.

**Structure.**

| Module | Concern |
| --- | --- |
| `src/ir/lowering/instruction-positions.ts` (new) | hands an IR instruction's site to what a sink took for it |
| `src/backend/linear/operand-stack.ts` | the same at the one place linear code is appended |
| `src/emit/instr-encoding.ts` | an instruction without a place belongs to the one before it, else to the enclosing one |
| `src/emit/sourcemap.ts` | reading, relocating and shifting a finished map, next to the generator |
| `src/ir-option/edited-text.ts` (new) | the way back through `define` and the export rewrite, split out of `javascript-program.ts` |
| `src/optimize.ts` | hands the map to wasm-opt and takes it back through every round |

**Duplicates removed.** One position mechanism for both paths; one locator for `define`, export edits, errors and maps
(it also corrects the columns of errors); the command line of wasm-opt is built in one context object.

**Acceptance criteria**

- A stack trace leads to the right TypeScript line on both backends, with and without wasm-opt.
- Without a map all bytes stay the same; with a map only the `sourceMappingURL` section is added.
- No pass asks whether it may touch positioned code; no second map reader or writer.

## Result (2026-12-25, against main 41d010ca3)

- `scripts/prepared-byte-identity.mts`, 805 programs: identical, except the two that asked for a source map. One
  compiles now, the other is refused only for its C ABI. With a map, the code of every program is identical too.
- Lines mapped in an object program: 22 (old path 18, all included). Number functions: every line with code (old path 0).
- wasm-opt -O3, -O4, compact and fast, both backends: valid binaries of the same size with and without a map.
- Compile time without a map: unchanged (median of 25: 332 and 317 ms, base 342 and 321 ms).
- With a map the in-process Binaryen module is not used, because it has no map interface: only the `wasm-opt` program.
  Where that is missing, the build stays unoptimized with the usual warning.
- Runtime functions have no place. A file the compiler adds (libraries, the value bridge) is not in `sources`.

## Review (fresh context, 2026-12-25)

First verdict "not met", for one bug: a file name with a colon (`C:/p/m.js`) lost the whole map where wasm-opt's output
goes through WAT text. Fixed: wasm-opt sees the files by index. Also fixed: no test for that route, a place past the
end of the file for appended startup code, and a misleading warning without the `wasm-opt` program. Rebutted: the
changed message in `issue-3527` ("hole") is already on main, where that test fails.
