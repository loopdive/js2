---
id: 8838
title: "IR text: a source file with its IR as comments behind each line, and example programs as tests"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [3030]
---

# The IR behind its source lines

## Problem

The IR could be seen only as an object dump. A PR that changes it shows no difference except a hash or the Wasm bytes,
so a reviewer cannot see what became of a construct.

`pnpm run annotate:ir <file>` prints the source unchanged, with the final IR of the standalone Prepared path behind each
line (the project lead's choice: the source stays, the IR is the comment):

```js
function counter() { //| func @counter() -> externref {
  let count = 0;     //|   %0: f64 = const f64 0
                     //|   %1: boxed<f64> = refcell.new %0
```

`tests/fixtures/ir-text/` holds five small programs in this form. Each file is the input and the expectation: the test
removes the notes, compiles, and compares. `npx vitest run tests/issue-8838-annotated-ir.test.ts -u` rewrites them.

## Implementation Plan

Measured on main 6e143a4f4e: four functions list all 98 instruction kinds by hand to say which fields hold operands or
nested buffers: `directUses`, `forEachNestedBuffer`, `mapNestedBuffers` (`src/ir/core/nodes.ts`) and `collectIrUses`
(`src/ir/lowering/buffer-walks.ts`). A printer would have been the next.

- `src/ir/core/instruction-fields.ts`: one row per kind with its operand and buffer fields. The types derive both from
  the node interfaces, so a missing kind or field is a compile error that names it. The four functions read the table
  instead of their switches; `collectIrUses` keeps only the four kinds in which it differs. Two more lists of the same
  facts (`runtime/verify.ts`, `passes/inline-small.ts`) follow in #8840.
- `src/ir/text/`: `format-values` (types, constants, references), `function-lines` (one function as lines),
  `annotate-source` (notes behind lines, and their removal), `annotate-program` (joins them). No TypeScript import.
- `src/ir/lowering/lowering-trace.ts`: the source position of each instruction, only while the tool records it. The
  source-map capture is not usable here: it refuses a program with one unmapped instruction, by design.
- `src/ir/from-ast.ts`: the hook. Six copies of the same source-position block become `entersSourceSite`.
- `describeIrType` takes the text of a storage type as a parameter instead of getting a second type printer.
- The test is a Prepared-agreement pin, so the merge queue runs it for every change under `src/ir/`.

Kept small on purpose: a construct whose IR is long (classes, `for…of` over an unknown value) is not in the examples,
because every PR that touches it would have to rewrite the same file.

Acceptance:

- The five programs match their fixtures, and running the update twice changes nothing.
- Code quality: the text adds no list of instruction kinds and no second type printer; no budget grant.
- Bytes: `scripts/prepared-byte-identity.mts` (805 programs) and Acorn are the same as on main.
- Compile time of Acorn is unchanged within the noise.

## Result

- 805 of 805 proving programs give the same line as main 6e143a4f4e (761 compile, the rest are refused alike).
- (Corrected in #8840) The Acorn figures below are from the ordinary pipeline, not the Prepared path.
- Acorn 2,726,681 bytes, the same hash. Compile time in three runs side by side with main (s):
  32.7, 29.8, 31.4 against 33.2, 30.3, 29.8, so no difference beyond the noise.
- The text of a function is in IR order. A loop's update therefore stands after the body and names its line
  (`<- line 4`).
- Positions follow the innermost expression or statement. Support functions that the compiler adds have no source line
  and are left out.
