// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Import/global registration and late index-space fixups. */
import { isRetiredEcmaScriptExternClass } from "../../host-import-policy.js";
import { registerWideBigIntTypes } from "../bigint-wide.js";
import { buildOpenBigIntType } from "../../runtime/wasmgc/values/bigint-carrier-layouts.js";
import type { Instr, ValType, WasmFunction } from "../../ir/types.js";
import {
  buildBoxNumberType,
  buildBoxBooleanType,
  buildExternRefTestBody,
  buildToBooleanDefinition,
} from "../../runtime/wasmgc/values/primitive-layouts.js";
import {
  buildBoxNumberBody,
  buildBoxNumberLocals,
  buildUnboxNumberBody,
  buildUnboxNumberLocals,
  buildTypeofNumberBody,
} from "../../runtime/wasmgc/values/number-bodies.js";
import {
  buildUnboxBooleanBody,
  buildUnboxBooleanLocals,
  buildTypeofBooleanBody,
} from "../../runtime/wasmgc/values/boolean-bodies.js";
import { buildBoxBigIntBody, buildTypeofBigIntBody } from "../../runtime/wasmgc/values/bigint-primitive-bodies.js";
import type { CodegenContext, ExternClassInfo } from "../context/types.js";
import { resolveWidenedVarKey } from "../widened-var-key.js";
import { addFuncType } from "./types.js";
import { mintDefinedFunc, pushDefinedFunc } from "../func-space.js";
import { addImport, ensureExnTag } from "./physical-imports.js";
export { addImport, ensureExnTag } from "./physical-imports.js";
// #808 — dependencies of the import-collection/registration functions moved
// here from index.ts (relative paths rebased for src/codegen/registry/).
import { ts, forEachChild } from "../../ts-api.js";
import { ensureLateImport, flushLateImportShifts } from "../shared.js";
import { nativeStringLiteralInstrs } from "../native-string-literals.js";
import { nativeStringLayoutOf } from "../native-strings-shared.js";
import { buildIsUndefinedExternBody, undefinedSingletonActive, ensureAnyValueType } from "../any-helpers.js";
import {
  createUnifiedCollectorState,
  finalizeUnifiedCollector,
  unifiedVisitNode,
} from "./import-collector-delegates.js";
import { mapTsTypeToWasm } from "../../checker/type-mapper.js";
import { UNDEF_F64_BITS } from "../value-tags.js";
import { STANDALONE_REGEXP_REFLECTION_PROPS } from "../regexp-standalone.js";
import { reconcileNativeStrFinalizeShift } from "../expressions/late-imports.js";
import { emitWasiErrorConstructor } from "./error-constructor-delegates.js";
import { emitNativeParseNumber } from "./parse-number-delegates.js";
import {
  buildStringToBigIntBody,
  buildStringToBigIntLocals,
} from "../../runtime/wasmgc/values/string-to-bigint-body.js"; // (#6642 S61)
import { boxBooleanBody } from "../interned-boolean-boxes.js"; // (#3780) interned true/false carriers
import { gcFragment, neutralToGc } from "../../wasm/physical/neutral-to-gc.js";

function stringConstantExternrefInstrs(ctx: CodegenContext, value: string): Instr[] {
  return [...nativeStringLiteralInstrs(ctx, value), { op: "extern.convert_any" }];
}

/** Keep registry import collection independent of the codegen barrel. */
function isTupleType(type: ts.Type): boolean {
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  const object = type as ts.ObjectType;
  if ((object.objectFlags & ts.ObjectFlags.Tuple) !== 0) return true;
  if ((object.objectFlags & ts.ObjectFlags.Reference) !== 0) {
    const target = (type as ts.TypeReference).target;
    if (target && (target.objectFlags & ts.ObjectFlags.Tuple) !== 0) return true;
  }
  return false;
}

function stripRegExpInferenceWrapper(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr)
  ) {
    expr = (
      expr as
        | ts.ParenthesizedExpression
        | ts.AsExpression
        | ts.TypeAssertion
        | ts.SatisfiesExpression
        | ts.NonNullExpression
    ).expression;
  }
  return expr;
}

function isStaticRegExpExpressionForInference(ctx: CodegenContext, expr: ts.Expression): boolean {
  const unwrapped = stripRegExpInferenceWrapper(expr);
  if (unwrapped.kind === ts.SyntaxKind.RegularExpressionLiteral) return true;
  if (ts.isNewExpression(unwrapped) || (ts.isCallExpression(unwrapped) && !unwrapped.questionDotToken)) {
    const callee = stripRegExpInferenceWrapper(unwrapped.expression);
    return ts.isIdentifier(callee) && callee.text === "RegExp";
  }
  if (ts.isIdentifier(unwrapped)) {
    const sym = ctx.checker.getSymbolAtLocation(unwrapped);
    const declaration = sym?.getDeclarations()?.find((node) => ts.isVariableDeclaration(node)) as
      | ts.VariableDeclaration
      | undefined;
    return declaration?.initializer !== undefined && isStaticRegExpExpressionForInference(ctx, declaration.initializer);
  }
  return false;
}

function isSymbolMatchKeyForInference(arg: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(arg) &&
    ts.isIdentifier(arg.expression) &&
    arg.expression.text === "Symbol" &&
    arg.name.text === "match"
  );
}

function isStaticRegExpMatchArrayCallForImportScan(ctx: CodegenContext, call: ts.CallExpression): boolean {
  const callee = stripRegExpInferenceWrapper(call.expression);
  if (ts.isPropertyAccessExpression(callee)) {
    const method = callee.name.text;
    if (method === "exec") return isStaticRegExpExpressionForInference(ctx, callee.expression);
    if (method === "match" && call.arguments.length === 1)
      return isStaticRegExpExpressionForInference(ctx, call.arguments[0]!);
    return false;
  }
  if (ts.isElementAccessExpression(callee) && isSymbolMatchKeyForInference(callee.argumentExpression)) {
    return call.arguments.length === 1 && isStaticRegExpExpressionForInference(ctx, callee.expression);
  }
  return false;
}

function isStandaloneRegExpMatchArrayValue(ctx: CodegenContext, expr: ts.Expression): boolean {
  const unwrapped = stripRegExpInferenceWrapper(expr);
  if (ts.isCallExpression(unwrapped)) return isStaticRegExpMatchArrayCallForImportScan(ctx, unwrapped);
  if (!ts.isIdentifier(unwrapped)) return false;
  const sym = ctx.checker.getSymbolAtLocation(unwrapped);
  const declaration = sym?.getDeclarations()?.find((node) => ts.isVariableDeclaration(node)) as
    | ts.VariableDeclaration
    | undefined;
  const initializer = declaration?.initializer ? stripRegExpInferenceWrapper(declaration.initializer) : undefined;
  return initializer !== undefined && ts.isCallExpression(initializer)
    ? isStaticRegExpMatchArrayCallForImportScan(ctx, initializer)
    : false;
}

/**
 * Record a string constant for inline materialization. WasmGC strings are
 * native, so no `string_constants` global is imported: `stringGlobalMap` keeps
 * the sentinel `-1` (the `collectStringLiterals` finalize convention) and use
 * sites materialize the literal inline (#1174).
 */
export function addStringConstantGlobal(ctx: CodegenContext, value: string): void {
  addStringConstantGlobals(ctx, [value]);
}

/** Record several string constants (see {@link addStringConstantGlobal}). */
export function addStringConstantGlobals(ctx: CodegenContext, values: Iterable<string>): void {
  for (const value of values) {
    if (ctx.stringGlobalMap.has(value)) continue;
    ctx.stringGlobalMap.set(value, -1);
    ctx.stringLiteralMap.set(value, `__str_${ctx.stringLiteralCounter}`);
    ctx.stringLiteralValues.set(`__str_${ctx.stringLiteralCounter}`, value);
    ctx.stringLiteralCounter++;
    ctx.mod.stringPool.push(value);
  }
}

/** Return the absolute Wasm global index for a new module-defined global. */
export function nextModuleGlobalIdx(ctx: CodegenContext): number {
  return ctx.numImportGlobals + ctx.mod.globals.length;
}

/** Convert an absolute Wasm global index to a local module-globals array index. */
export function localGlobalIdx(ctx: CodegenContext, absIdx: number): number {
  return absIdx - ctx.numImportGlobals;
}

/**
 * Absolute tag index for the `__exn_tag` export. Identical to the historic
 * `numImportTags + exnTagIdx` for a module-defined tag (a non-linked module has
 * no tag imports at all); an imported tag (#5226) is already absolute.
 */
export function exportedExnTagIndex(
  ctx: CodegenContext,
  mod: { imports: readonly { desc: { kind: string } }[] },
): number {
  // (#5383 S2m) `exnTagImported` is the standalone twin of `sharedExnTag` — in
  // both cases the tag lives in the IMPORT space, so `exnTagIdx` is already
  // absolute and adding the import-tag count would name a different tag.
  if (ctx.sharedExnTag || ctx.exnTagImported) return ctx.exnTagIdx;
  return mod.imports.filter((imp) => imp.desc.kind === "tag").length + ctx.exnTagIdx;
}

// ---------------------------------------------------------------------------
// #808 — import collection & registration functions extracted from index.ts.
// Behaviour-preserving verbatim move (byte-identity guarded via
// scripts/prove-emit-identity.mjs). See plan/issues/808-*.
// ---------------------------------------------------------------------------

export function collectAllSourceImports(ctx: CodegenContext, sourceFile: ts.SourceFile): void {
  const state = createUnifiedCollectorState(sourceFile);
  forEachChild(sourceFile, (node) => unifiedVisitNode(ctx, state, node));
  finalizeUnifiedCollector(ctx, state);
}

/** Register union type helper imports (typeof checks, boxing/unboxing) */
export function addUnionImports(ctx: CodegenContext): void {
  if (ctx.hasUnionImports) return;
  ctx.hasUnionImports = true;

  // #2039: settle any deferred ensureLateImport batch before this pass bakes
  // or shifts funcIdx values. With native semantic providers the helper
  // registration below computes indices from the post-batch `numImportFuncs`;
  // the compatibility provider's internal shift uses `importsBefore`. Either
  // way, a still-pending batch flush would later re-apply its delta on top —
  // an over-shift that desyncs funcMap/bodies from actual function positions
  // (same mechanism as the ensureObjectRuntime guard; see object-runtime.ts).
  flushLateImportShifts(ctx, null);

  // With native semantic providers (#1180/#1471/#4397), emit Wasm-native
  // implementations of the box / unbox / typeof / is_truthy helpers instead of
  // `env::*` host imports. The native implementations preserve the
  // same name + signature so existing call sites
  // (`ctx.funcMap.get("__unbox_number")` etc.) work unchanged.
  // Same dual-mode pattern as #679 (strings) and #682 (RegExp).
  addUnionImportsAsNativeFuncs(ctx);
}

/**
 * Append a native union helper at the next defined slot and record it in `funcMap`.
 *
 * (#6687) `__box_number` gets a STABLE (#1916 S3) handle instead of a live index: callers bake it
 * into bodies that no late-import shifter reaches while a JS-environment late import lands — a
 * class async-generator method's param prologue during its `__async_resume_f*` compile — where a
 * live index went stale-low (`call` into `__num_ryu_to_buf`, invalid Wasm). Same physical slot,
 * resolved at emit, so the binary is byte-identical wherever the live index was already correct.
 */
function pushNativeUnionHelper(ctx: CodegenContext, fn: WasmFunction): void {
  const stable = fn.name === "__box_number";
  const funcIdx = stable ? mintDefinedFunc(ctx) : ctx.numImportFuncs + ctx.mod.functions.length;
  ctx.funcMap.set(fn.name, funcIdx);
  if (stable) pushDefinedFunc(ctx, funcIdx, fn);
  else ctx.mod.functions.push(fn);
}

/**
 * Wasm-native implementation of the union helper functions (#1180).
 *
 * Used under `--target wasi`, where the standard `env::*` host imports
 * cannot be satisfied by wasmtime. Instead of importing the helpers, we
 * register a small set of WasmGC struct types (`__box_number_struct`,
 * `__box_boolean_struct`) plus a synthesized function for each helper
 * with the SAME name and signature as the host-mode import. Existing
 * call sites that look helpers up via `ctx.funcMap.get("__unbox_number")`
 * etc. transparently call the native version.
 *
 * Semantics mirror the JS host runtime where possible:
 *   - `__box_number(f64)` wraps the value in a `__box_number_struct` and
 *     converts to externref via `extern.convert_any`.
 *   - `__unbox_number(externref)` returns 0 for null (matches `Number(null)`),
 *     extracts the value if the externref is a `__box_number_struct`,
 *     otherwise returns `NaN` (matches `Number(opaque host value)`).
 *   - `__box_boolean(i32)` / `__unbox_boolean(externref)` mirror the
 *     number variants with an `i32` payload.
 *   - `__is_truthy(externref)` returns 0 for null and for boxed-zero /
 *     boxed-NaN / boxed-false; returns 1 for any other ref (any non-null
 *     reference is truthy in JS).
 *   - `__typeof_number/string/boolean(externref)` use `ref.test` against
 *     the appropriate boxed struct (string under wasi/nativeStrings is
 *     the NativeString struct at `ctx.anyStrTypeIdx`).
 *   - `__typeof_undefined(externref)` is `ref.is_null`.
 *   - `__typeof_object/function(externref)` are conservatively 0 — wasi
 *     binaries don't have a JS-side function or generic object value to
 *     surface here.
 *   - `__typeof(externref)` returns null externref. Producing a real
 *     type-tag string under nativeStrings would require constructing a
 *     NativeString per tag, which is deferred until a wasi caller
 *     actually needs the result of `typeof v` as a string. Today's
 *     callers either pre-fold the typeof at the AST level or compare
 *     against a string literal (which uses `__typeof_*` instead).
 *
 * Why a struct-based box rather than letting the externref carry a raw
 * f64: externref is opaque at the Wasm level — there's no way to read a
 * payload back out without going through the WasmGC any.* / ref.cast
 * machinery against a registered struct type. The struct gives us a
 * stable shape the unbox helper can pattern-match against, and the
 * `extern.convert_any` / `any.convert_extern` round-trip is a no-op at
 * the Wasm engine level.
 */
export function addUnionImportsAsNativeFuncs(ctx: CodegenContext): void {
  // #1807: settle any pending native-string finalize shift BEFORE registering
  // the union helpers. `reconcileNativeStrFinalizeShift` applies a SINGLE
  // uniform `(numImportFuncs - base)` delta to every defined function with a
  // baked `call funcIdx >= base`. That uniform model is only correct when all
  // those defined functions were registered at the SAME import count (`base`).
  //
  // The native-string helpers snapshot `base = numImportFuncs` at their first
  // emission (often `numImportFuncs == 0`, before any host import). If another
  // import is then added (e.g. `__make_callback`, or the generator-bridge
  // imports) BEFORE this union-helper block runs, the union helpers are
  // registered at a HIGHER import count — their `numImportFuncs + arrayPos`
  // indices already bake in those intervening imports. The end-of-finalize
  // reconcile would then over-shift them by exactly `(numImportFuncs_now -
  // base)`, pushing every `__typeof_*` / `__unbox_*` call target in callers
  // like the test262 `isSameValue` harness helper +N too high. After dead-import
  // elimination compacts the index space that surfaces as
  // `isSameValue ... call[0] expected type i32, found local.get of type
  // externref` — a stale call into an adjacent boxing helper (277 standalone
  // async-generator tests).
  //
  // Flushing here advances `base` to the current `numImportFuncs`, so the
  // already-registered native-string helpers absorb the intervening imports now
  // and the union helpers register at the SAME (re-based) `base`. The final
  // reconcile then applies one consistent delta to BOTH groups. No-op on the
  // default GC path (base stays -1) and when no import drifted the count.
  if (ctx.nativeStrHelperImportBase >= 0 && ctx.numImportFuncs > ctx.nativeStrHelperImportBase) {
    reconcileNativeStrFinalizeShift(ctx);
  }

  // 1. Register the boxed-value struct types. Both are immutable singletons.
  const boxNumStructIdx = ctx.mod.types.length;
  ctx.mod.types.push(buildBoxNumberType());

  const boxBoolStructIdx = ctx.mod.types.length;
  ctx.mod.types.push(buildBoxBooleanType());

  const bigIntStructIdx = ctx.mod.types.length;
  ctx.mod.types.push(buildOpenBigIntType());
  registerWideBigIntTypes(ctx, bigIntStructIdx);
  ctx.nativeBoxNumberTypeIdx = boxNumStructIdx;
  ctx.nativeBoxBooleanTypeIdx = boxBoolStructIdx;
  ctx.nativeBigIntTypeIdx = bigIntStructIdx;

  // 2. Pre-compute func types — addFuncType de-dupes by signature so
  //    repeated calls return the same typeIdx.
  const externrefToI32 = addFuncType(ctx, [{ kind: "externref" }], [{ kind: "i32" }]);
  const externrefToF64 = addFuncType(ctx, [{ kind: "externref" }], [{ kind: "f64" }]);
  const externrefToI64 = addFuncType(ctx, [{ kind: "externref" }], [{ kind: "i64", bigint: true }]);
  const f64ToExternref = addFuncType(ctx, [{ kind: "f64" }], [{ kind: "externref" }]);
  const i32ToExternref = addFuncType(ctx, [{ kind: "i32" }], [{ kind: "externref" }]);
  const i64ToExternref = addFuncType(ctx, [{ kind: "i64", bigint: true }], [{ kind: "externref" }]);
  const externrefToExternref = addFuncType(ctx, [{ kind: "externref" }], [{ kind: "externref" }]);

  if (ctx.anyStrTypeIdx >= 0 && !ctx.funcMap.has("__str_to_number")) {
    emitNativeParseNumber(ctx, new Set(["__str_to_number"]));
  }
  const strToNumberIdx = ctx.funcMap.get("__str_to_number");

  // (#6642 S61) Native StringToBigInt operands. `__bigint_ctor`s terminal used
  // to throw SyntaxError for EVERY string, which is what makes a linked
  // standalone Temporal provider hand back a raw JSBI limb array instead of a
  // BigInt (it converts via `globalThis.BigInt(x.toString(10))`). The scan is
  // spliced INLINE rather than minted as its own function so the function index
  // space does not move — see string-to-bigint-body.ts.
  const strFlattenIdx = ctx.nativeStrHelpers.get("__str_flatten");
  const strToBigIntLayout =
    ctx.anyStrTypeIdx >= 0 && ctx.nativeStrTypeIdx >= 0 && ctx.nativeStrDataTypeIdx >= 0 && strFlattenIdx !== undefined
      ? nativeStringLayoutOf(ctx)
      : undefined;

  // (#2106 S1) `undefinedSingleton` regime support for the union natives:
  // when active, `undefined` is a non-null extern-wrapped tag-1 `$AnyValue`
  // (never `ref.null.extern`), so ToBoolean must classify it FALSY, the
  // typeof cluster must answer "undefined" for the singleton and "object"
  // for null, and `__typeof_undefined` flips off bare `ref.is_null`.
  // Inactive (default): every body below is byte-identical to legacy.
  const s1Active = undefinedSingletonActive(ctx);
  if (s1Active) ensureAnyValueType(ctx);
  const s1AnyValIdx = s1Active ? ctx.anyValueTypeIdx : -1;

  /** Synthesize a native helper at the next defined slot — see {@link pushNativeUnionHelper}. */
  const registerNative = (
    name: string,
    typeIdx: number,
    body: Instr[],
    locals: { name: string; type: ValType }[] = [],
  ): void => pushNativeUnionHelper(ctx, { name, typeIdx, locals, body, exported: false });

  const throwNativeError = (errorName: "TypeError" | "RangeError" | "SyntaxError", message: string): Instr[] => {
    emitWasiErrorConstructor(ctx, errorName, 1);
    addStringConstantGlobal(ctx, message);
    const ctorIdx = ctx.funcMap.get(`__new_${errorName}`)!;
    const tagIdx = ensureExnTag(ctx);
    return [...stringConstantExternrefInstrs(ctx, message), { op: "call", funcIdx: ctorIdx }, { op: "throw", tagIdx }];
  };

  // 3. __box_number(f64) -> externref
  // (#3673) i31 fast path: an integral value in the signed-31-bit range is
  // encoded as an UNBOXED `(ref i31)` — no allocation. Every consumer that
  // discriminates boxed numbers carries a matching i31 arm. Excluded: -0
  // (i31 cannot carry the sign — `1/x` and Object.is would lose it), NaN and
  // infinities (fail the trunc round-trip), and values outside [-2^30, 2^30-1]
  // (fail the shl/shr round-trip).
  registerNative(
    "__box_number",
    f64ToExternref,
    neutralToGc(buildBoxNumberBody(boxNumStructIdx)),
    buildBoxNumberLocals(),
  );

  // 4. __unbox_number(externref) -> f64
  //    Local 1 is an anyref temp used to ref.test then ref.cast without
  //    re-evaluating the parameter (which is fine — it's a local.get —
  //    but the temp shape mirrors the spec'd structure for symmetry).
  registerNative(
    "__unbox_number",
    externrefToF64,
    neutralToGc(
      buildUnboxNumberBody(
        boxNumStructIdx,
        boxBoolStructIdx,
        strToNumberIdx !== undefined && ctx.anyStrTypeIdx >= 0
          ? { kind: "native-string", anyStringTypeIdx: ctx.anyStrTypeIdx, toNumber: strToNumberIdx }
          : { kind: "absent", evidence: "selected-primitive-only" },
      ),
    ),
    buildUnboxNumberLocals(),
  );

  // 5. __box_boolean(i32) -> externref — interned carriers (#3780).
  registerNative("__box_boolean", i32ToExternref, boxBooleanBody(ctx, boxBoolStructIdx));

  // #1644 Slice E1 — __box_bigint(i64) -> externref. In no-JS-host mode a
  // bigint-branded i64 needs a WasmGC carrier so it cannot fall through to the
  // number-box path and lose its BigInt identity at the externref frontier.
  registerNative("__box_bigint", i64ToExternref, neutralToGc(buildBoxBigIntBody(bigIntStructIdx)));

  // 6. __unbox_boolean(externref) -> i32
  //    Returns the boxed value if it's a __box_boolean_struct, otherwise
  //    falls back to Boolean-coercion: null → false, any non-null ref
  //    that isn't a boxed bool → ALSO false (under wasi we don't
  //    distinguish other truthy refs at the unbox level; the runtime
  //    fallback in `helpers.ts` does `v ? 1 : 0` which would say true,
  //    but for unbox-as-typed-call-arg the safe default is false).
  //    Boxed numbers go through __unbox_number first, then truthy-check.
  registerNative(
    "__unbox_boolean",
    externrefToI32,
    neutralToGc(buildUnboxBooleanBody(boxBoolStructIdx)),
    buildUnboxBooleanLocals(),
  );

  // #1644 Slice E1 — __to_bigint(externref) -> i64. This is the native
  // ToBigInt frontier for values already represented by the standalone
  // BigInt struct, plus boolean -> 0n/1n. Boxed numbers throw TypeError per
  // ECMA-262 §7.1.13; native string parsing is deferred to the constructor
  // slice, so unsupported non-BigInt refs also throw instead of becoming 0.
  registerNative(
    "__to_bigint",
    externrefToI64,
    [
      { op: "local.get", index: 0 },
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: throwNativeError("TypeError", "Cannot convert null or undefined to a BigInt"),
      },
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.tee", index: 1 },
      { op: "ref.test", typeIdx: bigIntStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 1 },
          { op: "ref.cast", typeIdx: bigIntStructIdx },
          { op: "struct.get", typeIdx: bigIntStructIdx, fieldIdx: 0 },
          { op: "return" },
        ],
      },
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: boxBoolStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 1 },
          { op: "ref.cast", typeIdx: boxBoolStructIdx },
          { op: "struct.get", typeIdx: boxBoolStructIdx, fieldIdx: 0 },
          { op: "i64.extend_i32_u" },
          { op: "return" },
        ],
      },
      ...throwNativeError("TypeError", "Cannot convert value to a BigInt"),
    ],
    [{ name: "$any_temp", type: { kind: "anyref" } as ValType }],
  );

  // #1644 Slice E1/E2 bridge — minimal no-JS-host BigInt(value). Handles the
  // standalone carriers that can be represented without a string parser:
  // bigint identity, boolean -> 0n/1n, and integral finite boxed numbers.
  registerNative(
    "__bigint_ctor",
    externrefToI64,
    [
      { op: "local.get", index: 0 },
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: throwNativeError("TypeError", "Cannot convert null or undefined to a BigInt"),
      },
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.tee", index: 1 },
      { op: "ref.test", typeIdx: bigIntStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 1 },
          { op: "ref.cast", typeIdx: bigIntStructIdx },
          { op: "struct.get", typeIdx: bigIntStructIdx, fieldIdx: 0 },
          { op: "return" },
        ],
      },
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: boxBoolStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 1 },
          { op: "ref.cast", typeIdx: boxBoolStructIdx },
          { op: "struct.get", typeIdx: boxBoolStructIdx, fieldIdx: 0 },
          { op: "i64.extend_i32_u" },
          { op: "return" },
        ],
      },
      // (#3673) i31 small int → i64.
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: -20 },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 1 },
          { op: "ref.cast", typeIdx: -20 },
          { op: "i31.get_s" },
          { op: "i64.extend_i32_s" },
          { op: "return" },
        ],
      },
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: boxNumStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 1 },
          { op: "ref.cast", typeIdx: boxNumStructIdx },
          { op: "struct.get", typeIdx: boxNumStructIdx, fieldIdx: 0 },
          { op: "local.tee", index: 2 },
          { op: "local.get", index: 2 },
          { op: "f64.ne" },
          { op: "local.get", index: 2 },
          { op: "f64.floor" },
          { op: "local.get", index: 2 },
          { op: "f64.ne" },
          { op: "i32.or" },
          { op: "local.get", index: 2 },
          { op: "f64.const", value: 2 ** 63 },
          { op: "f64.ge" },
          { op: "i32.or" },
          { op: "local.get", index: 2 },
          { op: "f64.const", value: -(2 ** 63) },
          { op: "f64.lt" },
          { op: "i32.or" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: throwNativeError(
              "RangeError",
              "The number cannot be converted to a BigInt because it is not an integer",
            ),
          },
          { op: "local.get", index: 2 },
          { op: "i64.trunc_sat_f64_s" },
          { op: "return" },
        ],
      },
      // (#6642 S61) String operand — §7.1.14 StringToBigInt, scanned natively
      // into the i64 the `$BigInt` carrier holds. Spliced inline (no new
      // function index, so no already-emitted `call` immediate shifts); leaves
      // one i64, consumed by the `return` that follows. A grammar violation
      // throws SyntaxError from inside the scan.
      ...(strToBigIntLayout !== undefined && strFlattenIdx !== undefined
        ? neutralToGc([
            { op: "local.get", index: 1 },
            { op: "object.is", type: strToBigIntLayout.anyStrTypeIdx },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...buildStringToBigIntBody(
                  strToBigIntLayout,
                  strFlattenIdx,
                  1,
                  3,
                  gcFragment(throwNativeError("SyntaxError", "Cannot convert string to a BigInt")),
                ),
                { op: "return" },
              ],
            },
          ])
        : []),
      // Non-string, non-number, non-boolean, non-bigint operands keep the
      // pre-#6642 terminal verbatim.
      ...throwNativeError("SyntaxError", "Cannot convert string to a BigInt in standalone mode"),
    ],
    [
      { name: "$any_temp", type: { kind: "anyref" } as ValType },
      { name: "$num_temp", type: { kind: "f64" } },
      ...(strToBigIntLayout !== undefined ? buildStringToBigIntLocals(strToBigIntLayout) : []),
    ],
  );

  // 7. __is_truthy(externref) -> i32 — ToBoolean, shared with the Prepared dynamic value (#7354 T).
  const truthy = buildToBooleanDefinition({
    anyValueTypeIdx: s1AnyValIdx >= 0 ? s1AnyValIdx : undefined,
    schedule: ctx.fastStrictEq === true ? "tag-first" : "legacy",
    boxNumberTypeIdx: boxNumStructIdx,
    boxBooleanTypeIdx: boxBoolStructIdx,
    bigIntTypeIdx: bigIntStructIdx,
    anyStringTypeIdx: ctx.anyStrTypeIdx >= 0 ? ctx.anyStrTypeIdx : undefined,
  });
  registerNative("__is_truthy", externrefToI32, neutralToGc(truthy.body), truthy.locals);

  // 8. __typeof_number(externref) -> i32 — `ref.test $box_number_struct`.
  registerNative("__typeof_number", externrefToI32, neutralToGc(buildTypeofNumberBody(boxNumStructIdx)));

  // 9. __typeof_boolean(externref) -> i32 — `ref.test $box_boolean_struct`.
  registerNative("__typeof_boolean", externrefToI32, neutralToGc(buildTypeofBooleanBody(boxBoolStructIdx)));

  // 10. __typeof_bigint(externref) -> i32 — `ref.test $BigInt`.
  registerNative("__typeof_bigint", externrefToI32, neutralToGc(buildTypeofBigIntBody(bigIntStructIdx)));

  // 11. __typeof_string(externref) -> i32. Under nativeStrings (auto-on
  //     for wasi) strings are NativeString structs at `ctx.anyStrTypeIdx`.
  //     If that type isn't registered, return 0 (no string in scope).
  if (ctx.anyStrTypeIdx >= 0) {
    registerNative("__typeof_string", externrefToI32, neutralToGc(buildExternRefTestBody(ctx.anyStrTypeIdx)));
  } else {
    registerNative("__typeof_string", externrefToI32, [{ op: "i32.const", value: 0 }]);
  }

  // 12. __typeof_undefined(externref) -> i32 — `ref.is_null` (legacy: null and
  //     undefined share the null-extern bit pattern). (#2106 S1) Under the
  //     `undefinedSingleton` regime: tag-1 `$AnyValue` ∨ UNDEF_F64 box; a null
  //     externref answers 0 (typeof null is "object", not "undefined").
  {
    const s1Body = s1Active ? buildIsUndefinedExternBody(ctx, 1, UNDEF_F64_BITS) : undefined;
    registerNative(
      "__typeof_undefined",
      externrefToI32,
      s1Body ?? [{ op: "local.get", index: 0 }, { op: "ref.is_null" }],
      s1Body !== undefined ? [{ name: "$any_temp", type: { kind: "anyref" } as ValType }] : [],
    );
  }

  // 13. __typeof_object(externref) -> i32 — non-null AND not number AND
  //     not boolean AND not bigint AND not function. We approximate as "non-null and
  //     not a boxed primitive" — sufficient for the common typeof
  //     dispatch use cases. Returns 0 conservatively for boxed numbers
  //     and boxed booleans.
  registerNative(
    "__typeof_object",
    externrefToI32,
    [
      { op: "local.get", index: 0 },
      { op: "ref.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        // (#2106 S1) typeof null IS "object" (§13.5.3) — under the singleton
        // regime a null externref means JS null, so answer 1. Legacy: null
        // means null-or-undefined; keep the historical 0.
        then: [{ op: "i32.const", value: s1Active ? 1 : 0 }, { op: "return" }],
      },
      // (#2106 S1) the tag-1 `$undefined` singleton is NOT an object.
      ...(s1AnyValIdx >= 0
        ? ([
            { op: "local.get", index: 0 },
            { op: "any.convert_extern" },
            { op: "local.tee", index: 1 },
            { op: "ref.test", typeIdx: s1AnyValIdx },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: 1 },
                { op: "ref.cast", typeIdx: s1AnyValIdx },
                { op: "struct.get", typeIdx: s1AnyValIdx, fieldIdx: 0 },
                { op: "i32.const", value: 1 },
                { op: "i32.eq" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [{ op: "i32.const", value: 0 }, { op: "return" }],
                },
              ],
            },
          ] satisfies Instr[])
        : []),
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.tee", index: 1 },
      { op: "ref.test", typeIdx: boxNumStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [{ op: "i32.const", value: 0 }, { op: "return" }],
      },
      // (#3673) i31 small int is a number → not this type.
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: -20 },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [{ op: "i32.const", value: 0 }, { op: "return" }],
      },
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: boxBoolStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [{ op: "i32.const", value: 0 }, { op: "return" }],
      },
      { op: "local.get", index: 1 },
      { op: "ref.test", typeIdx: bigIntStructIdx },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [{ op: "i32.const", value: 0 }, { op: "return" }],
      },
      // (#2107) native string ($AnyString) → "string", NOT "object". Under
      // nativeStrings/standalone a string value is a `$AnyString` GC struct
      // carried as externref; without this guard `typeof (s: any) === "object"`
      // wrongly held and `=== "string"` was the only true arm via the separate
      // __typeof_string helper, so both string-tagged comparisons disagreed.
      ...(ctx.anyStrTypeIdx >= 0
        ? ([
            { op: "local.get", index: 1 },
            { op: "ref.test", typeIdx: ctx.anyStrTypeIdx },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [{ op: "i32.const", value: 0 }, { op: "return" }],
            },
          ] satisfies Instr[])
        : []),
      // non-null, not a boxed primitive → object
      { op: "i32.const", value: 1 },
    ],
    [{ name: "$any_temp", type: { kind: "anyref" } as ValType }],
  );

  // 14. __typeof_function(externref) -> i32 — wasi binaries don't expose
  //     callable JS functions to the outside, so this is conservatively 0.
  registerNative("__typeof_function", externrefToI32, [{ op: "i32.const", value: 0 }]);

  // 14a. __is_callable(externref) -> i32 — deliberately DISTINCT from
  // `__typeof_function`: class constructors report typeof "function" but have
  // no [[Call]]. `fillStandaloneTypeofClosureArms` fills this conservative
  // placeholder at finalize from the same host-free carrier inventory, omitting
  // only class-object singletons.
  registerNative("__is_callable", externrefToI32, [{ op: "i32.const", value: 0 }]);

  // 14b. __is_class_object(externref) -> i32 — (#6625) true only for a
  // class-object SINGLETON (`class C {}`'s own value, not an instance).
  // Conservative placeholder; `fillStandaloneTypeofClosureArms` fills the real
  // body at finalize from the class-object identity ladder plus (across a
  // linked provider) the wasm→wasm boundary's own identity ladder.
  registerNative("__is_class_object", externrefToI32, [{ op: "i32.const", value: 0 }]);

  // 15. __typeof(externref) -> externref — the MATERIALIZED typeof result.
  //     (#2965) This was a `ref.null.extern` stub ("defer until a wasi caller
  //     needs the typeof RESULT as a string"), which silently broke every
  //     standalone site where the typeof string is a VALUE rather than an
  //     inline `typeof x === "…"` compare: `var t = typeof x`,
  //     `assert_sameValue_str(typeof(o.p), "undefined")` (the test262 runner's
  //     paren-form transform miss), any typeof flowing through a param. The
  //     result was a null externref, so `t === "undefined"` was false for
  //     EVERY tag and `t.length` trapped. Classify with the same dispatch the
  //     `__typeof_*` predicates above use (null → "undefined", box_number →
  //     "number", box_boolean → "boolean", $BigInt → "bigint", $AnyString →
  //     "string", else → "object"). (#2175 V2-S1) A closure/function value read
  //     back here would otherwise fall through to "object";
  //     `fillStandaloneTypeofClosureArms` splices a closure `ref.test` →
  //     "function" arm before the terminal at finalize (closures aren't all
  //     registered yet at this registration point), so the materialized result
  //     agrees with the `__typeof_function` predicate. The tag is returned as
  //     an inline NativeString (sentinel-safe, no funcidx baked — the #2515
  //     discipline; string literals here are type-index-only instructions, so
  //     the late-import finalize shift cannot desync this body). Falls back to
  //     the old stub only when no native-string type is registered (then no
  //     string content could be represented anyway).
  if (ctx.nativeStrTypeIdx >= 0) {
    const typeofTagArm = (test: Instr[], tag: string): Instr[] => [
      ...test,
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...stringConstantExternrefInstrs(ctx, tag), { op: "return" }],
      },
    ];
    registerNative(
      "__typeof",
      externrefToExternref,
      [
        // null externref → undefined (matches __typeof_undefined = ref.is_null).
        // (#2106 S1) Under the singleton regime null means JS null → "object"
        // (§13.5.3), and the tag-1/UNDEF-box arm below answers "undefined".
        ...typeofTagArm([{ op: "local.get", index: 0 }, { op: "ref.is_null" }], s1Active ? "object" : "undefined"),
        ...(s1Active
          ? (() => {
              const test = buildIsUndefinedExternBody(ctx, 1, UNDEF_F64_BITS);
              return test !== undefined ? typeofTagArm(test, "undefined") : [];
            })()
          : []),
        { op: "local.get", index: 0 },
        { op: "any.convert_extern" },
        { op: "local.set", index: 1 },
        ...typeofTagArm(
          [
            { op: "local.get", index: 1 },
            { op: "ref.test", typeIdx: boxNumStructIdx },
            // (#3673) …or an i31-boxed small int.
            { op: "local.get", index: 1 },
            { op: "ref.test", typeIdx: -20 },
            { op: "i32.or" },
          ],
          "number",
        ),
        ...typeofTagArm(
          [
            { op: "local.get", index: 1 },
            { op: "ref.test", typeIdx: boxBoolStructIdx },
          ],
          "boolean",
        ),
        ...typeofTagArm(
          [
            { op: "local.get", index: 1 },
            { op: "ref.test", typeIdx: bigIntStructIdx },
          ],
          "bigint",
        ),
        ...(ctx.anyStrTypeIdx >= 0
          ? typeofTagArm(
              [
                { op: "local.get", index: 1 },
                { op: "ref.test", typeIdx: ctx.anyStrTypeIdx },
              ],
              "string",
            )
          : []),
        // non-null, not a boxed primitive, not a string → object
        ...stringConstantExternrefInstrs(ctx, "object"),
      ],
      [{ name: "$any_temp", type: { kind: "anyref" } as ValType }],
    );
  } else {
    registerNative("__typeof", externrefToExternref, [{ op: "ref.null.extern" }]);
  }

  // #2508 — native `__host_eq` (Strict Equality, §7.2.16) and
  // `__same_value_zero` (SameValueZero, §7.2.11) over two boxed externrefs, so
  // standalone `any[].indexOf/lastIndexOf/includes` need no JS host import. Tag
  // dispatch mirrors the inline `===` lowering (#1776, binary-ops.ts): both
  // number → unbox f64 & compare; both boolean → unbox i32; both bigint →
  // i64; else reference identity on the WasmGC `eq` heap type. The ONLY
  // difference between Strict and SameValueZero is the number arm's NaN case:
  // Strict has NaN ≠ NaN (`f64.eq`), SameValueZero has NaN = NaN. Both treat
  // +0 = -0 as equal, which `f64.eq` already gives.
  {
    const externref2ToI32 = addFuncType(ctx, [{ kind: "externref" }, { kind: "externref" }], [{ kind: "i32" }]);
    const typeofNumIdx = ctx.funcMap.get("__typeof_number")!;
    const typeofBoolIdx = ctx.funcMap.get("__typeof_boolean")!;
    const typeofBigIdx = ctx.funcMap.get("__typeof_bigint")!;
    const unboxNumIdx = ctx.funcMap.get("__unbox_number")!;
    const unboxBoolIdx = ctx.funcMap.get("__unbox_boolean")!;
    const toBigIdx = ctx.funcMap.get("__to_bigint")!;
    const EQ_HEAP = -19; // WasmGC `eq` abstract heap type

    // params: l=0, r=1 ; locals: la=2 (anyref), ra=3 (anyref)
    const bothTag = (tagIdx: number): Instr[] => [
      { op: "local.get", index: 0 },
      { op: "call", funcIdx: tagIdx },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: tagIdx },
      { op: "i32.and" },
    ];
    // String VALUE equality is NOT inlined here. A boxed-any STRING element
    // compares by content (`["x"].indexOf("x")` must match), which needs a
    // `__str_flatten`+`__str_equals` call. But those helpers live in the
    // native-string regime BELOW the union-helper base, and any call to them
    // baked into THIS union-helper body drifts under the late-import finalize
    // shift (`reconcileNativeStrFinalizeShift` re-bases every `call funcIdx >=
    // base`), landing on the wrong function — the encoder then patches the stack
    // with `extern.convert_any; …; drop`, which the GC validator accepts but
    // wasm-opt rejects ("popping from empty stack", surfaced as the
    // native-messaging-smoke CI failure). Rather than fight the cross-regime
    // index shift, the string arm falls back to `eq`-heap ref identity here:
    // VALID Wasm, correct for interned/same-ref strings. String-element `any[]`
    // search-by-VALUE is a tracked #2508 follow-up that belongs in a
    // `__any_str_value_eq` helper registered in the native-string regime.
    // Build this entire nested arm for each owner. Stack-balance and the other
    // finalization passes mutate instruction arrays in their owning function's
    // local/control-flow context, so sharing even a nested then/else array
    // between __host_eq and __same_value_zero is ambiguous. A shallow spread
    // would still share the ref.eq conditional's child arrays.
    const identityArm = (): Instr[] => [
      // Materialise the anyref temps (locals 2/3) once, then dispatch ref
      // identity. This is also the current string fallback described above.
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "local.set", index: 2 },
      { op: "local.get", index: 1 },
      { op: "any.convert_extern" },
      { op: "local.set", index: 3 },
      { op: "local.get", index: 2 },
      { op: "ref.test", typeIdx: EQ_HEAP },
      { op: "local.get", index: 3 },
      { op: "ref.test", typeIdx: EQ_HEAP },
      { op: "i32.and" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          { op: "local.get", index: 2 },
          { op: "ref.cast", typeIdx: EQ_HEAP },
          { op: "local.get", index: 3 },
          { op: "ref.cast", typeIdx: EQ_HEAP },
          { op: "ref.eq" },
        ],
        else: [{ op: "i32.const", value: 0 }],
      },
    ];
    const bigintArm = (elseArm: Instr[]): Instr[] => [
      ...bothTag(typeofBigIdx),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          { op: "local.get", index: 0 },
          { op: "call", funcIdx: toBigIdx },
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: toBigIdx },
          { op: "i64.eq" },
        ],
        else: elseArm,
      },
    ];
    const boolArm = (elseArm: Instr[]): Instr[] => [
      ...bothTag(typeofBoolIdx),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          { op: "local.get", index: 0 },
          { op: "call", funcIdx: unboxBoolIdx },
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: unboxBoolIdx },
          { op: "i32.eq" },
        ],
        else: elseArm,
      },
    ];
    // numberArm: sameValueZero=true adds a NaN==NaN recovery (a!=a && b!=b).
    const numberArm = (sameValueZero: boolean, elseArm: Instr[]): Instr[] => {
      const cmp: Instr[] = [
        { op: "local.get", index: 0 },
        { op: "call", funcIdx: unboxNumIdx },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: unboxNumIdx },
      ];
      if (!sameValueZero) {
        cmp.push({ op: "f64.eq" });
      } else {
        // (la == ra) || (la != la && ra != ra)   [NaN === NaN under SVZ]
        // Stack has la, ra. Tee both into anyref-free f64 temps via locals 4/5.
        cmp.length = 0;
        cmp.push(
          { op: "local.get", index: 0 },
          { op: "call", funcIdx: unboxNumIdx },
          { op: "local.set", index: 4 },
          { op: "local.get", index: 1 },
          { op: "call", funcIdx: unboxNumIdx },
          { op: "local.set", index: 5 },
          // la == ra
          { op: "local.get", index: 4 },
          { op: "local.get", index: 5 },
          { op: "f64.eq" },
          // || (la!=la && ra!=ra)
          { op: "local.get", index: 4 },
          { op: "local.get", index: 4 },
          { op: "f64.ne" },
          { op: "local.get", index: 5 },
          { op: "local.get", index: 5 },
          { op: "f64.ne" },
          { op: "i32.and" },
          { op: "i32.or" },
        );
      }
      return [
        ...bothTag(typeofNumIdx),
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: cmp,
          else: elseArm,
        },
      ];
    };

    // __host_eq: Strict Equality. null === null (both ref.null extern) → the
    // identity arm's ref.test EQ fails for null (ref.null isn't an eq ref), so
    // handle the both-null case up front: ref.is_null l && ref.is_null r → 1.
    const nullArm = (rest: Instr[]): Instr[] => [
      { op: "local.get", index: 0 },
      { op: "ref.is_null" },
      { op: "local.get", index: 1 },
      { op: "ref.is_null" },
      { op: "i32.and" },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [{ op: "i32.const", value: 1 }],
        else: rest,
      },
    ];

    const eqLocals = [
      { name: "la", type: { kind: "anyref" } as ValType },
      { name: "ra", type: { kind: "anyref" } as ValType },
      { name: "fa", type: { kind: "f64" } as ValType },
      { name: "fb", type: { kind: "f64" } as ValType },
    ];

    registerNative(
      "__host_eq",
      externref2ToI32,
      nullArm(numberArm(false, boolArm(bigintArm(identityArm())))),
      eqLocals,
    );
    registerNative(
      "__same_value_zero",
      externref2ToI32,
      nullArm(numberArm(true, boolArm(bigintArm(identityArm())))),
      eqLocals,
    );
  }
}

/** Register the iterator protocol host imports if not already registered */
export function addIteratorImports(ctx: CodegenContext): void {
  // Guard: only register once
  if (ctx.funcMap.has("__iterator")) return;

  // (#2689) Add via the late-import batch (`ensureLateImport`) + an IMMEDIATE
  // `flushLateImportShifts`. This helper has TWO call contexts: the EARLY
  // collect-finalize (declarations.ts, before any function is registered) and
  // the LATE lazy fallback (compileForOfStatement, after functions already
  // baked `call`/`return_call` funcIdx values). Raw `addImport` bumps
  // `numImportFuncs` WITHOUT shifting already-baked defined-function indices, so
  // the LATE context silently desynced every earlier function's funcIdx — the
  // ESLint `SourceCode_new` tail call ended up pointing at `__iterator_next`
  // ("return_call: tail call type error"). The flushed batch shift fixes the
  // late context AND is a clean no-op early (no functions to shift, and the
  // immediate flush leaves NO lingering pending shift that would later
  // over-shift functions registered after these imports).
  const ER: ValType = { kind: "externref" };
  // __iterator: (externref) → externref — calls obj[Symbol.iterator]()
  ensureLateImport(ctx, "__iterator", [ER], [ER]);
  // __iterator_next: (externref) → (i32 done, externref value) — calls iter.next()
  // Multi-value result avoids the $IteratorResult struct: a freshly-built WasmGC
  // struct cannot survive the JS import hop (it surfaces as undefined in V8/Node;
  // see #1620 BLOCKED). The two primitives (i32 + externref) cross the JS↔Wasm
  // multi-value ABI cleanly, eliminating __iterator_done / __iterator_value.
  ensureLateImport(ctx, "__iterator_next", [ER], [{ kind: "i32" }, ER]);
  // __iterator_return: (externref) → void — calls iter.return() if it exists
  ensureLateImport(ctx, "__iterator_return", [ER], []);
  // __iterator_rest: (externref) → externref — drains a partially-consumed
  // iterator into a real JS Array for the `[...rest]` binding pattern (#1052).
  ensureLateImport(ctx, "__iterator_rest", [ER], [ER]);
  // Apply the batch's index shift NOW so a late call repairs already-baked
  // funcIdx immediately and no deferred shift lingers (the #2689 fix).
  flushLateImportShifts(ctx, ctx.currentFunc);
}

/**
 * Register the generator host imports if not already registered.
 *
 * The legacy generator codegen (eager-buffer model) uses these imports to
 * push yielded values into a JS array on the host side, then wrap that
 * buffer with `__create_generator` (or `__create_async_generator`) to
 * produce a Generator-like / AsyncGenerator-like object. The IR path
 * (slice 7 — #1169f) reuses the same set of imports — extracting this
 * registration out of `declarations.ts:1014-1062` into a standalone
 * exported helper so both legacy and IR can call it without duplicating
 * the import-shape declarations.
 *
 * Imports registered (all under `env`):
 *   - `__gen_create_buffer`   () → externref
 *   - `__gen_push_f64`        (externref, f64) → ()
 *   - `__gen_push_i32`        (externref, i32) → ()
 *   - `__gen_push_ref`        (externref, externref) → ()
 *   - `__gen_yield_star`      (externref, externref) → ()  (same shape as push_ref)
 *   - `__create_generator`    (externref, externref) → externref  (buf, pendingThrow)
 *   - `__create_async_generator` (externref, externref) → externref  (same shape)
 *   - `__gen_next`            (externref) → externref
 *   - `__gen_return`          (externref, externref) → externref
 *   - `__gen_throw`           (externref, externref) → externref
 *   - `__gen_result_value`    (externref) → externref
 *   - `__gen_result_value_f64` (externref) → f64
 *   - `__gen_result_done`     (externref) → i32
 *   - `__get_caught_exception` () → externref  (for the body's try/catch wrapper)
 */
export function addGeneratorImports(_ctx: CodegenContext): void {
  // (#7010) The eager buffer is host-only: the regime registers nothing and a
  // generator neither native lowering claims is refused at its emit site.
}

/** Scan user code and register only the extern class imports actually used */
export function collectUsedExternImports(ctx: CodegenContext, sourceFile: ts.SourceFile): void {
  const registered = new Set<string>();
  const isNativeEncodingClass = (className: string | undefined): boolean =>
    className === "TextEncoder" || className === "TextDecoder";

  // Pre-scan source for user-defined class names. A user-defined class shadows
  // any extern class with the same name (e.g. user `class Node` shadows DOM
  // `Node`). Without this guard, `${ClassName}_new` would be added as a host
  // import here, then collide on funcMap when class compilation later assigns
  // the same key to a defined-function index (#1284). The orphan import slot
  // then sits at the funcMap idx that the user-class registration overwrote,
  // and the late-import shift skips that key (it appears in importNames),
  // leaving funcMap[`${ClassName}_new`] pointing at an *adjacent* import slot
  // after subsequent late imports are added — so `new UserClass(...)` lowers
  // to a call against an unrelated host import (e.g. `__extern_set`).
  const userClassNames = new Set<string>();
  // Bare built-in constructors can be checker-unresolved in JavaScript files
  // that preprocessing upgrades to TypeScript grammar (for example when timer
  // declarations are injected). Keep a conservative source-wide binding set so
  // the syntactic extern fallback below never captures a user-shadowed name.
  const userValueNames = new Set<string>();
  // (#1794) A class is only a USER class if it is not ambient. `declare class X`
  // and classes inside `declare namespace N { class X }` ARE the extern-class
  // declarations themselves — collecting them here made the #1284 shadow guard
  // block its own extern registration, so every declare-namespace extern ctor
  // lowered to `undefined` (funcMap miss → muted reportError → null) and every
  // extern method/property import was suppressed. Latent since #1284
  // (2026-05-02); surfaced by the tests/externref.test.ts suite (5/5 failing)
  // while wiring node:events EventEmitter (#1794), which rides the
  // declare-namespace extern path.
  const isAmbientClassDecl = (node: ts.Node): boolean => {
    // Ancestor walk for a `declare` modifier: covers `declare class X` (own
    // modifier) and `declare namespace N { class X }` (the enclosing
    // ModuleDeclaration carries it). The ts-api shim does not expose
    // NodeFlags.Ambient, so the modifier walk is the portable check.
    for (let cur: ts.Node | undefined = node; cur !== undefined; cur = cur.parent) {
      const mods = (cur as { modifiers?: readonly ts.Node[] }).modifiers;
      if (mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) return true;
    }
    return false;
  };
  function collectUserClassNames(node: ts.Node): void {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name && !isAmbientClassDecl(node)) {
      userClassNames.add(node.name.text);
      userValueNames.add(node.name.text);
    }
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    ) {
      userValueNames.add(node.name.text);
    }
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name) {
      userValueNames.add(node.name.text);
    }
    if (ts.isImportClause(node) && node.name) {
      userValueNames.add(node.name.text);
    }
    if (ts.isImportSpecifier(node)) {
      userValueNames.add(node.name.text);
    }
    if (ts.isNamespaceImport(node)) {
      userValueNames.add(node.name.text);
    }
    forEachChild(node, collectUserClassNames);
  }
  collectUserClassNames(sourceFile);

  function resolveExtern(className: string, memberName: string, kind: "method" | "property"): ExternClassInfo | null {
    // User-defined classes shadow extern classes — never resolve to extern (#1284).
    if (userClassNames.has(className)) return null;
    let current: string | undefined = className;
    while (current) {
      const info = ctx.externClasses.get(current);
      // (#6979) ECMAScript builtins have no host extern-class imports any more.
      if (info && isRetiredEcmaScriptExternClass(info.className)) return null;
      if (info) {
        if (kind === "method" && info.methods.has(memberName)) return info;
        if (kind === "property" && info.properties.has(memberName)) return info;
      }
      current = ctx.externClassParent.get(current);
    }
    return null;
  }

  function register(importName: string, params: ValType[], results: ValType[]) {
    if (registered.has(importName)) return;
    registered.add(importName);
    const t = addFuncType(ctx, params, results);
    const linked = ctx.linkedPackageBindings.get(importName);
    addImport(ctx, linked?.module ?? "env", linked?.field ?? importName, { kind: "func", typeIdx: t });
  }

  function visit(node: ts.Node) {
    // new ClassName()
    if (ts.isNewExpression(node)) {
      const type = ctx.checker.getTypeAtLocation(node);
      const inferredClassName = type.getSymbol()?.name;
      const bareClassName = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
      const className =
        inferredClassName ??
        (bareClassName && !userValueNames.has(bareClassName) && ctx.externClasses.has(bareClassName)
          ? bareClassName
          : undefined);
      if (
        className &&
        !(className === "RegExp") &&
        !userClassNames.has(className) &&
        !isNativeEncodingClass(className)
      ) {
        const info = ctx.externClasses.get(className);
        if (info && !isRetiredEcmaScriptExternClass(info.className)) {
          register(`${info.importPrefix}_new`, info.constructorParams, [{ kind: "externref" }]);
        }
      }
    }

    // RegExp literal (/pattern/flags) → needs RegExp_new import

    // RegExp(pattern, flags) call without `new` — compileCallExpression
    // emits the RegExp_new host call directly. Register it here so the
    // import exists by the time codegen runs. (#1055)

    // obj.prop or obj.method(...)
    if (ts.isPropertyAccessExpression(node)) {
      // Skip if this is the target of an assignment (setter handled below)
      const isAssignTarget =
        node.parent &&
        ts.isBinaryExpression(node.parent) &&
        node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        node.parent.left === node;

      if (!isAssignTarget) {
        const objType = ctx.checker.getTypeAtLocation(node.expression);
        const className = objType.getSymbol()?.name;
        const memberName = node.name.text;
        if (className && !isNativeEncodingClass(className)) {
          const isCall = node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node;
          if (isCall) {
            const info = className === "RegExp" ? null : resolveExtern(className, memberName, "method");
            if (info) {
              const sig = info.methods.get(memberName)!;
              register(`${info.importPrefix}_${memberName}`, sig.params, sig.results);
            }
          } else {
            // #1914 — standalone answers RegExp reflection reads natively
            // (struct fields); never pre-register the env.RegExp_get_* host
            // import for them, matching the compile-path interception in
            // property-access.ts. Same set on both sides keeps a non-handled
            // prop on the (refusing) extern path instead of silently losing
            // its import.
            const isStandaloneNativeRegExpProp =
              className === "RegExp" && STANDALONE_REGEXP_REFLECTION_PROPS.has(memberName);
            const info = isStandaloneNativeRegExpProp ? null : resolveExtern(className, memberName, "property");
            if (info) {
              const propInfo = info.properties.get(memberName)!;
              register(`${info.importPrefix}_get_${memberName}`, [{ kind: "externref" }], [propInfo.type]);
            }
          }
        }
      }
    }

    // obj.prop = value
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left)
    ) {
      const objType = ctx.checker.getTypeAtLocation(node.left.expression);
      const className = objType.getSymbol()?.name;
      const propName = node.left.name.text;
      // #1914 — `re.lastIndex = v` is a native struct.set in standalone; do
      // not pre-register env.RegExp_set_lastIndex.
      const isStandaloneNativeRegExpWrite = className === "RegExp" && propName === "lastIndex";
      if (className && !isNativeEncodingClass(className) && !isStandaloneNativeRegExpWrite) {
        const info = resolveExtern(className, propName, "property");
        if (info) {
          const propInfo = info.properties.get(propName)!;
          register(`${info.importPrefix}_set_${propName}`, [{ kind: "externref" }, propInfo.type], []);
        }
      }
    }

    // obj[idx] on externref (e.g. HTMLCollection) → __extern_get
    if (ts.isElementAccessExpression(node)) {
      // Skip when element access is the callee of a call expression (e.g. obj['method']())
      // — the call handler compiles this as a direct method call, not a property read
      const isCallCallee = node.parent && ts.isCallExpression(node.parent) && node.parent.expression === node;
      const isNativeStandaloneRegExpMatchArray = isStandaloneRegExpMatchArrayValue(ctx, node.expression);
      const objType = ctx.checker.getTypeAtLocation(node.expression);
      const sym = objType.getSymbol();
      // Skip Array and tuple types — those use Wasm GC struct/array ops, not host import
      // Skip widened empty objects — those use struct.get, not host import
      // (#3364) resolve to the receiver's declaration key, not the bare name.
      const isWidenedVar =
        ts.isIdentifier(node.expression) &&
        ((): boolean => {
          const key = resolveWidenedVarKey(ctx, node.expression);
          return key !== undefined && ctx.widenedVarStructMap.has(key);
        })();
      if (
        !isCallCallee &&
        !isNativeStandaloneRegExpMatchArray &&
        sym?.name !== "Array" &&
        sym?.name !== "__type" &&
        sym?.name !== "__object" &&
        !isTupleType(objType) &&
        !isWidenedVar
      ) {
        const wasmType = mapTsTypeToWasm(objType, ctx.checker);
        if (wasmType.kind === "externref") {
          // (#2908) Host-free modes: DO NOT eagerly seed the `env::__extern_get`
          // HOST import here. `__extern_get` is a member of
          // OBJECT_RUNTIME_HELPER_NAMES, so under `--target standalone`/`wasi`
          // the compile-path `ensureLateImport(ctx, "__extern_get", …)` at every
          // dynamic-read site routes the name to the Wasm-native `__extern_get`
          // defined by `ensureObjectRuntime` (object-runtime.ts) — a DEFINED
          // function, no host import. But `ensureLateImport` short-circuits on
          // `funcMap.has(name)`: if THIS pre-scan has already registered the
          // host import into funcMap, that native routing never fires and the
          // module ships an unsatisfiable `env::__extern_get` (the standalone
          // dynamic-object-property leak — the single largest host-import leak
          // class, harness `verifyProperty`/`obj[name]` drives it into ~4.5k
          // tests). Skipping the pre-registration lets the native routing win;
          // host/gc mode is unchanged (still eagerly seeds the host import).
        }
      }
    }

    forEachChild(node, visit);
  }

  for (const stmt of sourceFile.statements) {
    forEachChild(stmt, visit);
  }
}
