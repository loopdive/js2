---
id: 7698
title: "Run-time RegExp pattern compiler: context-free body builders (no behaviour change)"
status: in-progress
created: 2026-12-02
updated: 2026-12-02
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
