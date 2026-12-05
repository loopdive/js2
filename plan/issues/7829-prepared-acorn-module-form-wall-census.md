---
id: 7829
title: "M2 wall census: acorn's module form on the Prepared path (standalone)"
status: ready
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7714, 7696, 7719]
---

# M2 wall census: acorn's module form on the Prepared path (standalone)

Plan-only issue: this measures milestone M2 of #7684 (acorn's dist module plus the generated driver) and names
its walls. It contains no code.

## Measurement

**Tree.** An integration tree, local and not pushed, at head `69e3737e`:

- main `07653251`;
- #7777 `673c74f2`;
- #7772 `699c384f`;
- #7885 `b9e53655`.

The only merge conflicts were the expectation rows in `tests/issue-7354-o2-object-values.test.ts`. Measured
2026-12-05.

**Command.** `pnpm dogfood:acorn-prepared --self-parse --form module --json`. Acorn is 8.16.0: 7,591 lines with the
driver, which makes 865 checks.

### Wall 1: export presentation

This is the only program-level refusal. After 168 s the compile refuses with `presentation-unsupported`. The
dogfood script reports only that code. A probe (`requiredPreparedFailure(result).gaps`) lists 22 gaps, one per
name in acorn's single `export { … }` declaration:

| Gap code | Count | Bindings |
|---|---|---|
| `global-export-join` | 15 | `Node`, `Parser`, `Position`, `SourceLocation`, `TokContext`, `Token`, `TokenType`, `defaultOptions`, `keywordTypes`, `lineBreak`, `lineBreakG`, `nonASCIIwhitespace`, `tokContexts`, `tokTypes`, `version` |
| `export-binding-join` | 7 | `getLineInfo`, `isIdentifierChar`, `isIdentifierStart`, `isNewLine`, `parse`, `parseExpressionAt`, `tokenizer` |

The source is `src/compiler/ir-program-presentation.ts`, in the exports join (~:520-600). That join accepts only
two kinds of export:

- a **numeric** global whose source binding, ABI slot and physical export join exactly;
- a **function** whose declaration has `primitive` slots and whose signature is numeric.

Acorn exports something else:

- classes and constructor functions (`Parser`, `Node`, …);
- objects (`defaultOptions`, `tokTypes`, …);
- RegExps (`lineBreak`, `lineBreakG`, `nonASCIIwhitespace`);
- a string (`version`);
- functions that take and return dynamic values (`parse`, `tokenizer`, …).

None of these has a standalone ABI today.

### Behind wall 1: no further walls

A probe removes the one `export { … }` declaration from a copy of acorn. This is a measuring device only: the
result is not acorn's module. With that copy:

- the compile succeeds in 121 s, producing a 3,674,941-byte binary with 0 imports;
- there are **0 abort bodies**;
- the run **completes**: all 865 checks pass, including acorn parsing its own dist file as a module.

So M2 differs from M1 (script form, done) only in the export presentation.

**Abort sites.** Guarded run-time aborts that this run does not take: 5,587 sites in 72 families. Not walls, for
reference. The largest families:

| Family | Sites |
|---|---|
| member write of a number, boolean, bigint or string whose prototype chain holds the key | 1,049, 1,049, 1,049, 1,048 |
| a sloppy-mode `this` that is not an object | 286 |
| member read with a computed key of a string | 168 |
| `Array.prototype.push` receiver needs an unheld primitive wrapper | 90 |
| a computed string key the receiver's chain lacks | 80 |

## Implementation Plan

Target structure. One change, in the presentation layer that owns the exports join
(`src/compiler/ir-program-presentation.ts`). It reuses the dynamic-value carrier that every Prepared program
already has. It adds no new export path to the legacy compiler.

Options for a source export that has no numeric ABI, under `--target standalone`:

1. **Export as the carrier.** A non-numeric global is exported as a global of the dynamic-value carrier type. A
   function with dynamic parameters is exported with carrier parameters and results. The join then checks that
   the slot, the export and the carrier type agree, the same exactness as the numeric rows. This keeps every
   export observable. It needs a carrier ABI decision, which the Component Model / WIT side shares
   (`unmapped-wit-export` is already a separate gap there).
2. **Internal-only for a closed program.** The Prepared whole program is closed: the driver is part of it and
   nobody outside instantiates the exports. Non-presentable exports stay internal, and the presentation records
   them as `not exported`. This is smaller, but it silently changes the module's public surface, which the IR
   rules forbid unless it is explicit. Accept it only as an opt-in program kind, never as a fallback.
3. **Measure M2 without exports.** Change the dogfood form so the driver imports acorn instead of appending to
   its module text. This only moves the wall: the ESM entry still has to present its exports or have none.

Recommendation: option 1. It is the general mechanism, and every module-form program with object or function
exports needs it, not just acorn. Before code:

- (a) Measure its yield on the Prepared test262 corpus: count the module tests refused with
  `global-export-join` / `export-binding-join` on current main.
- (b) Settle the carrier export type with the owner of the WIT/component presentation.

Code-quality acceptance: one carrier export row next to the numeric rows in the same join, with the same
exactness checks. No second join for carriers. No per-binding special cases.

## Acceptance

- `pnpm dogfood:acorn-prepared --self-parse --form module` compiles with 0 abort bodies, and its run completes
  with 865 checks.
- No module test262 verdict regresses. Prepared bytes are unchanged for programs without non-numeric exports.
  gc output is byte-identical.
