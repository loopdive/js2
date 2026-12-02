// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6677 — the runtime (Wasm-native) RegExp compiler: full-grammar fallback for
 * `new RegExp(dynamicPattern)` under `--target standalone`.
 *
 * `__regex_compile_dynamic_simple` (regexp-standalone.ts) hand-parses a small
 * literal/alternation subset and, for anything else, returned a POISONED
 * regexp whose first use throws `TypeError: Unsupported dynamic regular
 * expression pattern` (#4439). Real programs build their rules at run time —
 * marked's `k()` builder splices regex sources with `String.prototype.replace`
 * and calls `new RegExp(src, flags)` ~40 times at module init, using classes,
 * `{n,m}`, lazy quantifiers, lookahead AND lookbehind, backreferences, named
 * groups and `\p{…}` under `u`.
 *
 * This module compiles such a pattern to the SAME bytecode `compile.ts` emits
 * at compile time, in Wasm, at run time (the helpers and the driver body live
 * in src/runtime/wasmgc/values/regexp-pattern-compiler/; this module links them),
 * and hands back an ordinary `$NativeRegExp` — so matching, `lastIndex`,
 * `exec`/`replace`/`split`/… are the existing VM paths, unchanged. It is a
 * fallback: the simple compiler's subset keeps its own specialised lowering,
 * and only its out-of-subset patterns reach this function.
 *
 * Outcomes, per pattern:
 *   - compiles → a runnable `$NativeRegExp`;
 *   - definitely invalid (unterminated group/class, nothing to repeat,
 *     `[z-a]`, `{2,1}`, u-mode strictness, …) → `SyntaxError` at construction,
 *     as §22.2.3.1 requires;
 *   - valid-or-unknown but outside what the runtime can model (non-ASCII case
 *     folding, most Unicode properties, `v` mode, duplicate group names,
 *     `{n,m}` beyond 1000) → `null`, and the caller keeps the #4439 poison
 *     (catchable TypeError on first use). A refusal is recoverable; a wrong
 *     match is not.
 * Host imports: none.
 */
import type { Instr } from "../../ir/types.js";
import type { CodegenContext } from "../context/types.js";
import { mintDefinedFunc, pushDefinedFunc } from "../func-space.js";
import { hostRegExpRegisterInstrs } from "../helpers/host-regexp-search.js";
import { regexI32ArrayType } from "../native-regex.js";
import { nativeStringType } from "../native-strings.js";
import { RE_FLAG_I, RE_FLAG_U } from "../../runtime/contracts/regexp-bytecode.js";
import { addFuncType, registerStructType } from "../registry/types.js";
import { ensureExnTag } from "../registry/physical-imports.js";
import { defineCoreHelpers } from "../../runtime/wasmgc/values/regexp-pattern-compiler/core.js";
import { buildRegExpPatternCompilerDriver } from "../../runtime/wasmgc/values/regexp-pattern-compiler/driver.js";
import { I32 } from "../../runtime/wasmgc/values/regexp-pattern-compiler/dsl.js";
import { defineEmitter } from "../../runtime/wasmgc/values/regexp-pattern-compiler/emit.js";
import {
  buildRxStateType,
  RX_STATE_STRUCT_NAME,
  type RxEnv,
  type RxFnName,
} from "../../runtime/wasmgc/values/regexp-pattern-compiler/env.js";
import { defineParser } from "../../runtime/wasmgc/values/regexp-pattern-compiler/parse.js";
import { defineUnicodeProperties } from "../../runtime/wasmgc/values/regexp-pattern-compiler/unicode.js";
import { regexPropertySpans } from "./property-table.js";

const HELPERS: readonly RxFnName[] = [
  "grow",
  "node",
  "emit",
  "range",
  "peek",
  "peekAt",
  "scanGroups",
  "parseName",
  "nameIndex",
  "parseAlt",
  "parseTerm",
  "parseAtom",
  "parseGroup",
  "parseEscape",
  "escapeUnit",
  "legacyOctal",
  "hex",
  "readCp",
  "braceQuant",
  "parseClass",
  "classAtom",
  "foldRange",
  "shorthand",
  "property",
  "propMask",
  "gcRanges",
  "sortMerge",
  "complementFrom",
  "classNode",
  "uChar",
  "emitNode",
  "emitList",
  "emitAlt",
  "emitStar",
  "emitOpt",
  "emitPlus",
  "emitRep",
  "emitChar",
  "emitClear",
  "canEmpty",
  "capVisit",
  "classOffset",
  "drain",
];

const FULL_COMPILER = "__regex_compile_dynamic_full";

interface FullCompilerOptions {
  /** `$NativeRegExp` struct type index. */
  regexpStruct: number;
  /** `__str_flatten` function index. */
  flattenIdx: number;
  /** Instrs that construct and throw `SyntaxError("Invalid regular expression")`. */
  throwSyntax: Instr[];
}

/** Ensure the `$__RxState` struct and return its type index. */
function ensureRxStateType(ctx: CodegenContext): number {
  const existing = ctx.structMap.get(RX_STATE_STRUCT_NAME);
  if (existing !== undefined) return existing;
  const layout = buildRxStateType(regexI32ArrayType(ctx), ctx.nativeStrDataTypeIdx);
  return registerStructType(ctx, layout.name, layout.fields);
}

/** Reserve every helper's index and bind the env's sink to this module. */
function makeRxEnv(ctx: CodegenContext): RxEnv {
  const fn = {} as Record<RxFnName, number>;
  for (const name of HELPERS) fn[name] = mintDefinedFunc(ctx);
  return {
    st: ensureRxStateType(ctx),
    arr: regexI32ArrayType(ctx),
    sdata: ctx.nativeStrDataTypeIdx,
    tag: ensureExnTag(ctx),
    fn,
    propertySpans: regexPropertySpans(ctx),
    define: (name, definition) =>
      pushDefinedFunc(ctx, fn[name], {
        name: definition.name,
        typeIdx: addFuncType(ctx, definition.params, definition.results),
        locals: definition.locals,
        body: definition.body,
        exported: false,
      }),
  };
}

/**
 * Ensure `__regex_compile_dynamic_full(pattern, flagBits) -> (ref null
 * $NativeRegExp)` and its helpers exist; returns the function index.
 */
function ensureFullDynamicRegExpCompiler(ctx: CodegenContext, opts: FullCompilerOptions): number {
  const existing = ctx.nativeRegexHelpers.get(FULL_COMPILER);
  if (existing !== undefined) return existing;
  const E = makeRxEnv(ctx);
  const fnIdx = mintDefinedFunc(ctx);
  ctx.nativeRegexHelpers.set(FULL_COMPILER, fnIdx);
  ctx.funcMap.set(FULL_COMPILER, fnIdx);
  defineCoreHelpers(E);
  defineParser(E);
  defineUnicodeProperties(E);
  defineEmitter(E);
  const { locals, body } = buildRegExpPatternCompilerDriver(E, {
    flatStringTypeIdx: ctx.nativeStrTypeIdx,
    regexpTypeIdx: opts.regexpStruct,
    flattenFuncIdx: opts.flattenIdx,
    throwSyntax: opts.throwSyntax,
    afterCreate: hostRegExpRegisterInstrs(ctx, opts.regexpStruct), // (#6978)
  });
  pushDefinedFunc(ctx, fnIdx, {
    name: FULL_COMPILER,
    typeIdx: addFuncType(ctx, [nativeStringType(ctx), I32], [{ kind: "ref_null", typeIdx: opts.regexpStruct }]),
    locals,
    body,
    exported: false,
  });
  return fnIdx;
}

/**
 * The fallback step spliced into `__regex_compile_dynamic_simple`'s
 * out-of-subset branch: try the full compiler and return its regexp when it
 * produced one. `locals` = [pattern, flagBits, scratch `(ref null $NativeRegExp)`].
 */
export function fullDynamicRegExpAttempt(
  ctx: CodegenContext,
  regexpStruct: number,
  flattenIdx: number,
  locals: readonly [number, number, number],
  throwSyntax: Instr[],
): Instr[] {
  const [pattern, flagBits, scratch] = locals;
  const fnIdx = ensureFullDynamicRegExpCompiler(ctx, { regexpStruct, flattenIdx, throwSyntax });
  return [
    { op: "local.get", index: pattern },
    { op: "local.get", index: flagBits },
    { op: "call", funcIdx: fnIdx },
    { op: "local.tee", index: scratch },
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [],
      else: [{ op: "local.get", index: scratch }, { op: "ref.as_non_null" }, { op: "return" }],
    },
  ];
}

/**
 * Instrs that AND the simple compiler's "in subset" flag with "no `i`/`u`
 * flag" (standalone only; `[]` elsewhere). The simple compiler's per-unit
 * lowering is only right for flag-free code-unit matching: under `u` its `.`
 * consumes half a surrogate pair, and under `i` it ASCII-folds every unit, so
 * `/é/i` silently missed `É`. The full compiler models both (code-point
 * classes; exact ASCII folding, refusing the rest).
 */
export function simpleSubsetFlagGate(ctx: CodegenContext, flagBitsLocal: number): Instr[] {
  return [
    { op: "local.get", index: flagBitsLocal },
    { op: "i32.const", value: RE_FLAG_I | RE_FLAG_U },
    { op: "i32.and" },
    { op: "i32.eqz" },
    { op: "i32.and" },
  ];
}
