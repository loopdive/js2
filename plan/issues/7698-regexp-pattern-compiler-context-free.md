---
id: 7698
title: "Run-time RegExp pattern compiler: context-free body builders (no behaviour change)"
status: done
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: m
sprint: current
goal: ir-full-coverage
parent: 7684
depends_on: []
related: [7684, 7689, 7369, 6677]
---

# #7698 — The run-time RegExp pattern compiler as context-free body builders (acorn slice S4a)

## Problem

`new RegExp(<run-time string>, <flags>)` has no provider on the Prepared whole-program path: every form is the
build refusal `unknown class "RegExp"` (measured 2026-12-02 on #7722 head `b5dfedbe` merged with `origin/main`
`d93a7ae7`, strict Prepared entry). acorn 8.16.0 needs it twice: L279 `wordsRegexp`
(`new RegExp("^(?:" + words.replace(/ /g, "|") + ")$")`, which builds every keyword test) and L5831
(`new RegExp(pattern, flags)` for the value of a RegExp token).

The engine half exists. The legacy standalone compiler carries a Wasm-native pattern compiler
(`src/codegen/regex-runtime/`, #6677): a parser and an emitter written as 43 Wasm helper functions that produce
the same bytecode as the compile-time `compilePattern`, for the one VM. Measured the same day through the
ordinary `--target standalone` pipeline, import-free: `wordsRegexp`'s shape (`^(?:if|else)$`) matches and
rejects correctly; `new RegExp(p, "g")` keeps `lastIndex`; a non-ASCII class string built by concatenation
matches; `new RegExp("(")` throws a SyntaxError that `try/catch` catches.

The Prepared path cannot call it, for the reason R0 of #7369 met with the VM: the helpers are registered through
a `CodegenContext`, which that path does not have.

| File (`src/codegen/regex-runtime/`) | Lines | Uses of the context |
| --- | ---: | --- |
| `dsl.ts` | 193 | none |
| `core.ts` | 425 | none |
| `parse.ts` | 755 | none |
| `emit.ts` | 498 | none |
| `unicode.ts` | 273 | only `noteRegexPropertySource` / `regexPropertyTableLinked` (a per-compile "the source mentions `\p{`" note) |
| `env.ts` | 270 | `makeRxEnv`, `ensureRxStateType`, and `defineRxFn`'s registration (`pushDefinedFunc`, `addFuncType`) |
| `compiler.ts` | 334 | `ensureFullDynamicRegExpCompiler`, the driver's string layout and `hostRegExpRegisterInstrs` |
| `linear-search.ts` | 500 | not part of the pattern compiler (the linear matcher); out of scope |

(`wc -l` and `grep -n ctx` on `origin/main` `d93a7ae7`.)

## Implementation Plan

No behaviour change: the compiled output of every lane is byte-identical. This is R0's method
(`plan/issues/7369-prepared-regexp.md`) applied to the second half of the engine.

### Target structure

- **Target modules** (`native-runtime` layer, `src/runtime/wasmgc/values/regexp-pattern-compiler/`):
  `dsl.ts`, `core.ts`, `parse.ts`, `emit.ts`, `unicode.ts` (the helper definitions only), `env.ts` (the state
  layout, field and node constants, accessors, `RxEnv`, `defineRxFn`) and `driver.ts`
  (`buildRegExpPatternCompilerDriver`). Moved with `git mv`, so history follows; every importer is repointed,
  no re-export shim (review RV7337's rule).
- **`RxEnv` loses `ctx`.** It keeps the type and function indices it already has (`st`, `arr`, `sdata`, `tag`,
  `fn`, `withProps`) and gains one sink, `define(name, definition)`, where `definition` is
  `{ name, params, results, locals, body }`. `defineRxFn` builds the body exactly as today and hands it to the
  sink. No builder imports `src/codegen`.
- **The state struct is a declared layout.** `regExpPatternCompilerStateFields(i32Array, stringData)` returns the
  field list `ensureRxStateType` builds inline today; the legacy adapter registers it with `registerStructType`
  (as R0 did for `$NativeRegExp`), the Prepared realm will declare it from the same list.
- **The driver takes operands.** `buildRegExpPatternCompilerDriver(E, operands)` returns `{ locals, body }`.
  Operands: the flat-string type index, the RegExp carrier type index, the flatten function, and two
  caller-owned instruction sequences: `throwSyntax` (already one today) and `afterCreate` (legacy passes
  `hostRegExpRegisterInstrs`, which is empty on standalone).
- **Adapters stay in `src/codegen/regex-runtime/`**: `compiler.ts` keeps `ensureFullDynamicRegExpCompiler`,
  `fullDynamicRegExpAttempt` and `simpleSubsetFlagGate`; a small `env-legacy.ts` (or the head of `compiler.ts`)
  keeps `makeRxEnv` and `ensureRxStateType`, which resolve indices from `ctx` and register in the same order
  with the same names. `noteRegexPropertySource` / `regexPropertyTableLinked` stay with the adapter: they are
  bookkeeping of the legacy compile, not part of the generated runtime.
- **Reuses.** `registerStructType` for the state struct. The DSL, parser, emitter and property tables are
  moved, not copied.
- **Duplicate removed.** The hand-written struct registration in `ensureRxStateType` (types push, `structMap`,
  `typeIdxToStructName`, `structFields`) is the fourth copy of `registerStructType`'s body.

### Code-quality acceptance

- No file under the new directory imports `src/codegen`; `check-compiler-boundaries` classifies each as `clean`
  in `native-runtime`.
- `src/codegen/regex-runtime/` keeps only the adapters and `linear-search.ts`; `env.ts` there disappears or
  holds only context-bound code.
- No instruction literal exists in two places; no function over 300 lines, no file over 1,500; no budget grant.
- `scripts/dead-export-baseline.json` is unchanged (R1a's trap: the audit scans `src/codegen/` only; an export
  that only a test uses must not leave its view. Check before moving.).

### Correctness acceptance

- `scripts/byte-diff-corpus.mts --corpus regexp` on the base and on the branch, then `--compare`: 0 differing
  rows for the default, `standalone` and `wasi` targets (2,691 files × 3 on 2026-11-26).
- `--corpus sample`: 0 differing rows. `npm run -s check:prepared-bytes`: identical.
- `tests/issue-6677-runtime-regexp-full-grammar.test.ts` and the `tests/*regex*` / `*regexp*` files that
  construct a dynamic RegExp: the same results as on the base tree.

## Follow-up (S4b, own issue)

The Prepared realm reserves the helpers through the same builders, a contract constructs a RegExp object from two
strings (SyntaxError and the unsupported-pattern error through the realm's error constructors), and
`new RegExp(a, b)` / `RegExp(a, b)` lower to it for the pristine global. Stacked on #7722.

## Result

2026-12-03, base `origin/main` `67bd1bc0`. Commits: `ae697904` (flag move), `5aa1d682` (extraction), then the
review-round fixes on top of the lane head `926c7cda`.

### What moved

| From | To | Lines before → after |
| --- | --- | ---: |
| `src/codegen/regex-runtime/dsl.ts` | `src/runtime/wasmgc/values/regexp-pattern-compiler/dsl.ts` | 193 → 190 |
| `src/codegen/regex-runtime/core.ts` | `…/regexp-pattern-compiler/core.ts` | 425 → 425 |
| `src/codegen/regex-runtime/parse.ts` | `…/regexp-pattern-compiler/parse.ts` | 755 → 755 |
| `src/codegen/regex-runtime/emit.ts` | `…/regexp-pattern-compiler/emit.ts` | 498 → 497 |
| `src/codegen/regex-runtime/unicode.ts` | `…/regexp-pattern-compiler/unicode.ts` (helper definitions only) | 273 → 247 |
| `src/codegen/regex-runtime/env.ts` | `…/regexp-pattern-compiler/env.ts` (no `ctx`; owns `RX_FN_NAMES`) | 270 → 267 |
| `defineDriver` in `src/codegen/regex-runtime/compiler.ts` | `…/regexp-pattern-compiler/driver.ts` (`buildRegExpPatternCompilerDriverBody`) | new, 187 |
| `generalCategorySpans`, `noteRegexPropertySource`, `regexPropertyTableLinked` (unicode.ts) | `src/codegen/regex-runtime/property-table.ts` (`regexPropertySpans`) | new, 43 |
| — | `src/codegen/regex-runtime/compiler.ts` (adapter: `makeRxEnv`, `ensureRxStateType`, `ensureFullDynamicRegExpCompiler`, `fullDynamicRegExpAttempt`, `simpleSubsetFlagGate`) | 334 → 174 |
| `RE_FLAG_*` in `src/regexp-compiler/bytecode.ts` | `src/runtime/contracts/regexp-bytecode.ts` | 8 constants |

(`wc -l` on the base archive and on the branch.) Moves use `git mv`; every importer is repointed, no re-export.
`linear-search.ts` stays and now imports the DSL from its new place. `scripts/compiler-boundaries.json` records
the six `moves`; the seven runtime files are `clean` in `native-runtime` (layer entries, `minModules` 103 → 110,
plus their own appended `activationHistory` entry, R0's entry unchanged), their file records sit after R0's
regexp records; `property-table.ts` is classified like `compiler.ts`.

### Deviations from the plan (agreed with the lane lead during the work)

1. **Flag bits moved to the contract.** `parse.ts`, `emit.ts` and the driver read `RE_FLAG_I/M/S/U/V`, which lived
   in `regexp-compiler`, a layer `native-runtime` may not import. All eight `RE_FLAG_*` now sit in
   `src/runtime/contracts/regexp-bytecode.ts` above `ReOp` (where R0 put `ReOp`), in their own commit; importers in
   `regexp-compiler/`, `codegen/` and three tests are repointed. #7722 moves `RE_FLAG_G`/`RE_FLAG_Y` to the same
   place, the lead resolves that overlap. `regexp-standalone.ts` folds its two `./shared.js` imports so the file
   does not grow past its LOC budget.
2. **`withProps` became `propertySpans`.** The span table is enumerated from the host `RegExp`
   (`enumerateClassRanges`, `regexp-compiler` layer) at compile time, so the generated runtime cannot compute it.
   `RxEnv.propertySpans: readonly number[] | null` carries the table (`null` = not linked, `\p` refuses); the leaf
   short names live once, in `GENERAL_CATEGORY_LEAF_NAMES` of the runtime `unicode.ts`, which the adapter
   enumerates.
3. **State struct shape follows R0's siblings.** `buildRxStateType(i32Array, stringData)` returns the
   `StructTypeDef` (name `RX_STATE_STRUCT_NAME` = `__RxState`), like `buildRegExpFrameType`, instead of a bare field
   list; the adapter registers it with `registerStructType`.
4. The sink is `define(fn, { name, params, results, locals, body })`; the builder keeps the `__rx_<fn>` name.
   The helper list exists once: `RX_FN_NAMES` (env.ts, `as const`, in the former adapter `HELPERS` order, which
   fixes the reserved function indices) with `RxFnName` derived from it; the adapter mints in that order.
5. Review round: the driver returns R0's `RegExpVmBody` and takes `Readonly<RegExpPatternCompilerDriverOperands>`;
   the adapter's `FullCompilerOptions` layer is gone; `simpleSubsetFlagGate` lost its dead `ctx` parameter; the
   unused `remS` (and the then-unused `i32.div_s`/`i32.rem_s` members of the DSL's `BinOp`) are deleted; `maxUnit`
   and `stRef` are module-private. These change no instruction, registration order or name: the A/B and the
   Prepared bytes below were re-run on the final tree, the corpus runs date from `5aa1d682`.

### Byte identity

| Run | Command | Result |
| --- | --- | --- |
| test262 regexp corpus | `INPUT_ROOT=<worktree> npx tsx scripts/byte-diff-corpus.mts <tree> … --corpus regexp --jobs 3 --cache .tmp/bd-cache`, then `--compare` | IDENTICAL: default 2159 compiled / 532 failed on both / 0 differ; standalone 2160 / 531 / 0; wasi 2159 / 532 / 0; 6478 identical binaries, 0 crash, 0 order-dependent |
| sample corpus | same, `--corpus sample` | IDENTICAL: default 2212 / 493 / 0; wasi 14 / 12 / 0; 2226 identical binaries |
| focused A/B | 48 dynamic patterns (classes, quantifiers, lazy, lookahead/lookbehind, backrefs, named groups, `\p{…}` with and without `u`, `i`/`m`/`s`/`y`/`v`, invalid patterns) × with/without a `\p{` source marker (table linked or not) × {TS default, TS standalone, TS wasi, JS standalone} = 384 compiles per tree | 384/384 compiled, all sha256 equal |
| host accelerator A/B | same programs with `hostAccelerators: ["regexp"]` (driver `afterCreate` non-empty), TS and JS = 192 compiles per tree | 192/192 compiled, all sha256 equal |
| Prepared path | `npm run -s check:prepared-bytes` on both trees | 804 rows each (750 bytes, 53 refused, 1 threw), outputs identical |

Base tree: `git archive 67bd1bc0` under `.tmp/base`; test262 at submodule commit `b363f29d` (shallow fetch).
The two corpus runs were made on `5aa1d682`; the A/B rows and Prepared bytes were re-run on the final tree with the
same counts.

### Tests and gates

- `tests/issue-6677-runtime-regexp-full-grammar.test.ts` 2/2 and `tests/issue-4065.test.ts` 35/35
  (`--maxWorkers=1`), on the final tree; the same 37 pass on the base tree.
- `tests/issue-2591-vflag-q-string-disjunction.test.ts` (61), `tests/issue-3549.test.ts` (6),
  `tests/issue-6978-host-accelerators.test.ts` (9): pass (changed-root hook, both commits).
- Gates, chained, all OK on the final tree: `check-loc-budget` (merge-base and `LOC_GATE_BASE=67bd1bc0`),
  `check-func-budget` (both bases), `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports`
  (no baseline change), `check-compiler-boundaries --mode inventory` (`inventoryValid: true`, `errors: []`),
  `typecheck`, `check:ir-layering`. No budget grant.

### Merge with #7722

#7722 (head `418b7646`) moves `RE_FLAG_G` / `RE_FLAG_Y` into the same spot of
`src/runtime/contracts/regexp-bytecode.ts` with a re-export from `src/regexp-compiler/bytecode.ts`, touches the
import line above the one this PR rewrote in `src/codegen/regexp-standalone.ts`, and appends to the same two lists
in `scripts/compiler-boundaries.json`. Whichever lands second resolves by keeping one block of eight flags and no
re-export.
