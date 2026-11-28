// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Standalone runtime-eval provider ABI and direct-eval caller bridge. */
import { ts } from "../../ts-api.js";
import type { Instr, ValType } from "../../ir/types.js";
import { ensureAnyHelpers } from "../any-helpers.js";
import { emitCachedFuncClosureAccess, emitFuncRefAsClosure } from "../closures.js";
import { emitBuiltinNamespaceObject } from "../builtin-static-globals.js";
import { allocLocal } from "../context/locals.js";
import type { CodegenContext, FunctionContext } from "../context/types.js";
import { buildIrRuntimeEvalBoundaryPlan, directEvalSourceFiles } from "../../ir/runtime-eval-boundary-plan.js";
import {
  currentDirectEvalBindings,
  directEvalRunsAtScriptGlobal,
  emitEnsureDirectEvalActivationStatePoolInitialized,
} from "../direct-eval-environment.js";
import { definedFuncAt, mintDefinedFunc, pushDefinedFunc } from "../func-space.js";
import { topLevelFunctionDeclarationFor } from "../program-abi-source-callable-planning.js";
import {
  emitGlobalEnvironmentKey,
  emitGlobalEnvironmentObject,
  emitRuntimeEvalSharedValueUnwrap,
  ensureGlobalEnvironmentOperation,
} from "../global-environment.js";
import { isStrictContext } from "../../shared/is-strict-function.js";
import { stringConstantExternrefInstrs } from "../native-strings.js";
import { ensureObjVecBuilders } from "../object-runtime.js";
import { emitWasiErrorConstructor, isWasiErrorName } from "../registry/error-types.js";
import { addStringConstantGlobal, ensureExnTag, localGlobalIdx, nextModuleGlobalIdx } from "../registry/imports.js";
import { addFuncType, getOrRegisterRefCellType } from "../registry/types.js";
import {
  emitRuntimeEvalAotCallableAdapter,
  emitRuntimeEvalInterpretedCallableAdapterIfCallable,
  ensureRuntimeEvalCallableWrapHelper,
  refreshRuntimeEvalCallableTrampolines,
  RUNTIME_EVAL_WRAP_CALLABLE,
} from "../runtime-eval-callable.js";
import {
  buildRuntimeEvalValueUnwrap,
  emitPerSourceArms,
  emitRuntimeEvalProviderActive,
  emitRuntimeEvalRestoreOnUnwind,
  emitRuntimeEvalTagEnter,
  planRuntimeEvalSourceTags,
  RUNTIME_EVAL_PULL_GLOBALS,
  RUNTIME_EVAL_PUSH_GLOBALS,
  RUNTIME_EVAL_SHARED_TAG,
  runtimeEvalMirrorsPerSource,
  runtimeEvalProviderExit,
  runtimeEvalSourceTag,
  runtimeEvalTagRestore,
} from "../runtime-eval-boundary.js";
import { coerceType, compileExpression } from "../shared.js";
import { ensureRuntimeEvalCallableCarrier } from "../registry/expression-helper-delegates.js";
import { foldedEvalDeclarationNames } from "../../frontend/eval/declaration-names.js";
import { exactGlobalEvalStatement } from "../../eval-call-shape.js";
import { foldedEvalStaticSyntaxError } from "../../frontend/eval/script.js";
import { parseEvalScript, providerOwnsEvalDeclarations } from "./eval-script.js";
import { isRuntimeEvalProviderAbsent } from "./standalone-dynamic-code.js";
import { emitUndefined, ensureLateImport, flushLateImportShifts } from "./late-imports.js";

/** Core-Wasm provider namespace owned by #2928/#2527. */
export const RUNTIME_EVAL_IMPORT_MODULE = "js2wasm:runtime-eval";

/**
 * Build the program's runtime-eval boundary plan and enable the callable boundary it requires. The source tags
 * (#7644) derive from that plan and the same sources, so they are decided here too.
 */
export function applyRuntimeEvalBoundaryPlan(ctx: CodegenContext, sourceFiles: readonly ts.SourceFile[]): void {
  ctx.runtimeEvalBoundaryPlan = buildIrRuntimeEvalBoundaryPlan(sourceFiles, ctx.oracle);
  const evalSources = directEvalSourceFiles(ctx.runtimeEvalBoundaryPlan, sourceFiles);
  ctx.runtimeEvalSourceTags = planRuntimeEvalSourceTags(sourceFiles, evalSources);
  // (#6956) No runtime-eval provider linked: eval refuses in-module, so no callable boundary.
  if (ctx.runtimeEvalProviderAbsent !== true && ctx.runtimeEvalBoundaryPlan.callableBoundaryRequired) {
    ctx.runtimeEvalCallableBoundaryEnabled = true;
  }
}

/**
 * (#6979 S7-c) May this build import the `js2wasm:runtime-eval` provider ABI?
 * A capability question, not a semantic one: every native-regime build may,
 * except WASI, whose host has no runtime-eval provider — its eval calls keep
 * the #4195 refusal. Before WASI joined the regime this was the regime flag.
 */
export function runtimeEvalProviderLinkable(ctx: CodegenContext): boolean {
  return !ctx.wasi;
}

/** Does this module import the runtime-eval provider ABI (`js2wasm:runtime-eval`)? */
export function linksRuntimeEvalProvider(ctx: CodegenContext): boolean {
  return ctx.mod.imports.some((imp) => imp.module === RUNTIME_EVAL_IMPORT_MODULE);
}

/**
 * (#7643) This module is one side of the runtime-eval seam: it links the provider, or it defines the provider ABI.
 * Both sides exchange the runtime value types, so their finality must agree. It keys on the actual import rather than
 * `sharedRealmMayContainCanonicalValues`, which counts call sites that a folded or provider-absent consumer never links.
 */
export function sharesRuntimeEvalValueAbi(ctx: CodegenContext): boolean {
  return linksRuntimeEvalProvider(ctx) || ctx.runtimeEvalBoundaryPlan?.definesProvider === true;
}

const RUNTIME_EVAL_PULL_VALUE = "__runtime_eval_pull_value";
const RUNTIME_EVAL_PULL_READ = "__runtime_eval_pull_read";
const RUNTIME_EVAL_PULL_COERCE = "__runtime_eval_pull_coerce";
/** Private global-object slot carrying `[name, EvalBindingCell, ...]`. The
 * provider reads the structurally canonical cells into ENV_GLOBAL.names/slots;
 * the slot itself is deliberately non-enumerable and non-configurable. */
export const RUNTIME_EVAL_GLOBAL_LEXICAL_CELLS_PROPERTY = "__js2wasm_runtime_eval_global_lexical_cells__";
/** Hidden global-object slot holding this module's membrane hook carrier (see
 * the push body). Read by the provider at each entry. */
export const RUNTIME_EVAL_MEMBRANE_HOOK_PROPERTY = "__js2wasm_runtime_eval_membrane_hook__";
/** Extensible map for lexical names introduced by a global Script source. */
export const RUNTIME_EVAL_GLOBAL_DYNAMIC_LEXICALS_PROPERTY = "__js2wasm_runtime_eval_global_dynamic_lexicals__";
/**
 * (#4308 slice C) One extra activation-seed entry emitted at every
 * FUNCTION-scoped direct-eval call site, so a provider can tell an activation
 * apart from the global environment record.
 *
 * It exists because the three binding layers alone cannot: a declaration-free
 * ARROW caller has no `arguments` and no locals, so it arrives with all three
 * empty — byte-identical to global code inside a block, which also reaches this
 * entry (`directEvalRunsAtScriptGlobal` stops at Block). A provider that guesses
 * "empty ⇒ global" puts the arrow's eval-created `var`s on the global object
 * instead of its varEnv, silently and with green tests. Costing one name/cell
 * pair per call site buys the distinction outright.
 *
 * It is a SIGNAL, not a binding: no source can reference it (the `__js2wasm`
 * prefix is reserved), and the QuickJS provider drops it before the snapshot.
 * Keep byte-for-byte aligned with `RUNTIME_EVAL_NON_GLOBAL_SENTINEL` in
 * scripts/quickjs-eval-provider.mjs.
 */
export const RUNTIME_EVAL_NON_GLOBAL_SENTINEL = "__js2wasm_eval_nonglobal__";

/**
 * Is this direct eval's call site inside a function (of any kind, arrows
 * included)? Purely syntactic — no checker query, so no oracle involvement.
 */
function directEvalCallerIsFunctionScoped(call: ts.CallExpression): boolean {
  let node: ts.Node | undefined = call.parent;
  while (node) {
    if (ts.isSourceFile(node)) return false;
    if (ts.isFunctionLike(node)) return true;
    node = node.parent;
  }
  return false;
}

const RUNTIME_EVAL_GLOBAL_LEXICAL_CELL_GLOBAL_PREFIX = "\0runtime-eval-global-lexical-cell:";
const RUNTIME_EVAL_INTRINSIC_GLOBALS = [
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
];

/**
 * (#4633) Non-error intrinsics that must ALSO cross the provider seam by
 * identity. Same mechanism as {@link RUNTIME_EVAL_INTRINSIC_GLOBALS} — the
 * caller's own singleton is published on the shared realm carrier, and the
 * provider seeds its handle registry from it (`qjsSeedIntrinsicErrorIdentities`)
 * so the realm's same-named intrinsic maps to that singleton in BOTH
 * directions. Kept as a separate list because these are not error constructors:
 * the `isWasiErrorName` / `$Error_struct` family registration above applies only
 * to the error list.
 *
 * Measured motivation (test262 `harness/wellKnownIntrinsicObjects.js`): with the
 * name unseeded, `new Function("return " + src)()` for `Array` handed back an
 * opaque provider callback carrier — `typeof "function"` and `name "Array"`, but
 * `prototype === undefined`, `isArray === undefined`, and `new a(3)` producing a
 * zero-length non-array. So this fixes behaviour, not only `Object.is`.
 *
 * Scope is deliberately narrow: only names whose bare-identifier read already
 * resolves to an identity-stable singleton via `emitBuiltinNamespaceObject`. A
 * name that emitter declines simply stays unseeded (old box behaviour).
 */
const RUNTIME_EVAL_INTRINSIC_VALUE_GLOBALS = ["Array"];

function runtimeEvalGlobalBindingNames(ctx: CodegenContext): string[] {
  const names: string[] = [];
  const append = (name: string): void => {
    if (!names.includes(name)) names.push(name);
  };
  for (const name of ctx.globalObjectVarBindings ?? []) append(name);
  for (const name of ctx.topLevelFunctionNames) append(name);
  for (const name of RUNTIME_EVAL_INTRINSIC_GLOBALS) append(name);
  for (const name of RUNTIME_EVAL_INTRINSIC_VALUE_GLOBALS) append(name);
  return names;
}

function runtimeEvalGlobalLexicalBindingNames(ctx: CodegenContext): string[] {
  return [...(ctx.globalLexicalBindings ?? [])];
}

function runtimeEvalGlobalLexicalCellGlobalKey(name: string): string {
  return RUNTIME_EVAL_GLOBAL_LEXICAL_CELL_GLOBAL_PREFIX + name;
}

function ensureRuntimeEvalGlobalLexicalCell(
  ctx: CodegenContext,
  name: string,
): { globalIdx: number; refCellTypeIdx: number } {
  const key = runtimeEvalGlobalLexicalCellGlobalKey(name);
  const existing = ctx.moduleGlobals.get(key);
  const refCellTypeIdx = getOrRegisterRefCellType(ctx, { kind: "externref" });
  if (existing !== undefined) return { globalIdx: existing, refCellTypeIdx };
  const globalIdx = nextModuleGlobalIdx(ctx);
  ctx.mod.globals.push({
    name: `__runtime_eval_global_lexical_cell_${ctx.mod.globals.length}`,
    type: { kind: "ref_null", typeIdx: refCellTypeIdx },
    mutable: true,
    init: [{ op: "ref.null", typeIdx: refCellTypeIdx }],
  });
  // Keep the private entry in moduleGlobals so the established late imported-
  // global fixup shifts it together with every source-level module global.
  ctx.moduleGlobals.set(key, globalIdx);
  return { globalIdx, refCellTypeIdx };
}

function runtimeEvalSyncFunctionContext(ctx: CodegenContext, name: string, params: ValType[] = []): FunctionContext {
  const fctx: FunctionContext = {
    name,
    params: params.map((type, index) => ({ name: `source${index}`, type })),
    locals: [],
    localMap: new Map(),
    returnType: null,
    body: [],
    blockDepth: 0,
    breakStack: [],
    continueStack: [],
    labelMap: new Map(),
    savedBodies: [],
  };
  // Attach the reserved body before populating it. Global-string imports may
  // be registered by later names while this helper is still being built;
  // fixupModuleGlobalIndices walks module function bodies, so keeping this
  // array reachable makes earlier global.get/set instructions shift with them.
  const funcIdx = ctx.funcMap.get(name);
  const func = funcIdx === undefined ? undefined : definedFuncAt(ctx, funcIdx);
  if (func) func.body = fctx.body;
  return fctx;
}

function reserveRuntimeEvalGlobalBindingSync(ctx: CodegenContext): void {
  const typeIdx = addFuncType(ctx, [], [], "$runtime_eval_global_sync_type");
  for (const name of [RUNTIME_EVAL_PUSH_GLOBALS, RUNTIME_EVAL_PULL_GLOBALS]) {
    const funcIdx = mintDefinedFunc(ctx);
    pushDefinedFunc(ctx, funcIdx, {
      name,
      typeIdx,
      locals: [],
      body: [],
      exported: false,
    });
    ctx.funcMap.set(name, funcIdx);
  }
  ctx.runtimeEvalGlobalSyncReserved = true;
  refreshRuntimeEvalCallableTrampolines(ctx);
}

/**
 * §19.1 value properties of the global object. These are non-writable AND
 * non-configurable, so a define that specifies any attribute throws — which
 * the module mirror's `configurable: true` does.
 *
 * `var undefined;` at module scope is a common idiom in published packages
 * (axios pulls in several through `get-intrinsic`/`function-bind`). These
 * names therefore keep the pre-existing `configurable: false` spelling, which
 * matches the descriptor already there and so defines without throwing. They
 * are dropped from the MODULE carve-out only, never from the mirror itself —
 * the push and pull helpers must publish the same set of names or the pull's
 * lexical-cell invariant traps.
 */
const IMMUTABLE_GLOBAL_PROPERTY_NAMES: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"]);

/**
 * (#7106 A1) Does the global push publish each top-level function through its
 * cached singleton? Preparation plans that singleton before a component seals
 * (`collectPreparedTopLevelFunctionValueTargetUnitIds`); the per-site closure
 * of the other route cannot be planned, so its lane keeps the whole-program
 * runtime-eval withdrawal (`withdrawEvalBoundaryFunctions`). (#6979 S7-c) Every
 * native-regime build takes the cached-singleton route.
 */
export function runtimeEvalPushPublishesCachedFunctionValues(_ctx: CodegenContext): boolean {
  // (#6979 S7-c2) The native regime is the only WasmGC lowering, so the push
  // always publishes through the cached singleton.
  return true;
}

function emitRuntimeEvalGlobalBindingPushBody(
  ctx: CodegenContext,
  fctx: FunctionContext,
  includeLexicals = true,
): void {
  const names = runtimeEvalGlobalBindingNames(ctx);
  const lexicalNames = includeLexicals ? runtimeEvalGlobalLexicalBindingNames(ctx) : [];
  if (names.length === 0 && lexicalNames.length === 0) return;
  if (lexicalNames.length > 0) {
    addStringConstantGlobal(ctx, RUNTIME_EVAL_GLOBAL_LEXICAL_CELLS_PROPERTY);
    for (const name of lexicalNames) addStringConstantGlobal(ctx, name);
    ensureObjVecBuilders(ctx);
  }
  const setIdx = ensureGlobalEnvironmentOperation(ctx, fctx, "__extern_set");
  const defineIdx = ensureLateImport(
    ctx,
    "__defineProperty_value",
    [{ kind: "externref" }, { kind: "externref" }, { kind: "externref" }, { kind: "f64" }],
    [{ kind: "externref" }],
  );
  flushLateImportShifts(ctx, fctx);
  if (setIdx === undefined || emitGlobalEnvironmentObject(ctx, fctx) === null) return;
  const globalLocal = allocLocal(fctx, `__runtime_eval_global_${fctx.locals.length}`, { kind: "externref" });
  fctx.body.push({ op: "local.set", index: globalLocal });

  if (lexicalNames.length > 0) {
    const cellsLocal = allocLocal(fctx, `__runtime_eval_global_lexical_cells_${fctx.locals.length}`, {
      kind: "externref",
    });
    fctx.body.push({ op: "call", funcIdx: ctx.funcMap.get("__objvec_new")! }, { op: "local.set", index: cellsLocal });
    for (const name of lexicalNames) {
      const { globalIdx: cellGlobalIdx, refCellTypeIdx } = ensureRuntimeEvalGlobalLexicalCell(ctx, name);
      const valueLocal = allocLocal(fctx, `__runtime_eval_global_lexical_value_${name}_${fctx.locals.length}`, {
        kind: "externref",
      });
      const sourceGlobalIdx = ctx.moduleGlobals.get(name);
      if (sourceGlobalIdx === undefined) {
        emitUndefined(ctx, fctx);
      } else {
        const sourceType = ctx.mod.globals[localGlobalIdx(ctx, sourceGlobalIdx)]?.type ?? { kind: "externref" };
        fctx.body.push({ op: "global.get", index: sourceGlobalIdx });
        if (sourceType.kind !== "externref") coerceType(ctx, fctx, sourceType, { kind: "externref" });
      }
      fctx.body.push(
        { op: "local.set", index: valueLocal },
        { op: "global.get", index: cellGlobalIdx },
        { op: "ref.is_null" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            { op: "local.get", index: valueLocal },
            { op: "struct.new", typeIdx: refCellTypeIdx },
            { op: "global.set", index: cellGlobalIdx },
          ],
          else: [
            { op: "global.get", index: cellGlobalIdx },
            { op: "ref.as_non_null" },
            { op: "local.get", index: valueLocal },
            { op: "struct.set", typeIdx: refCellTypeIdx, fieldIdx: 0 },
          ],
        },
        { op: "local.get", index: cellsLocal },
        ...stringConstantExternrefInstrs(ctx, name),
        { op: "call", funcIdx: ctx.funcMap.get("__objvec_push")! },
        { op: "local.get", index: cellsLocal },
        { op: "global.get", index: cellGlobalIdx },
        { op: "ref.as_non_null" },
        { op: "extern.convert_any" },
        { op: "call", funcIdx: ctx.funcMap.get("__objvec_push")! },
      );
    }
    fctx.body.push({ op: "local.get", index: globalLocal });
    emitGlobalEnvironmentKey(ctx, fctx, RUNTIME_EVAL_GLOBAL_LEXICAL_CELLS_PROPERTY);
    fctx.body.push(
      { op: "local.get", index: cellsLocal },
      // has-value + explicitly writable:true, enumerable:false,
      // configurable:false. Later pushes may replace only the carrier value.
      { op: "f64.const", value: 0xb9 },
      { op: "call", funcIdx: ctx.funcMap.get("__defineProperty_value") ?? defineIdx! },
      { op: "drop" },
    );
  }

  addStringConstantGlobal(ctx, RUNTIME_EVAL_MEMBRANE_HOOK_PROPERTY);
  fctx.body.push({ op: "local.get", index: globalLocal });
  emitGlobalEnvironmentKey(ctx, fctx, RUNTIME_EVAL_MEMBRANE_HOOK_PROPERTY);
  fctx.body.push({ op: "ref.null.extern" });
  emitRuntimeEvalAotCallableAdapter(ctx, fctx);
  fctx.body.push(
    // has-value + writable, non-enumerable, non-configurable (as above).
    { op: "f64.const", value: 0xb9 },
    { op: "call", funcIdx: ctx.funcMap.get("__defineProperty_value") ?? defineIdx! },
    { op: "drop" },
  );

  const wrapCallableIdx = ensureRuntimeEvalCallableWrapHelper(ctx);
  for (const name of names) {
    emitPerSourceArms(ctx, fctx, name, () => {
      if (emitMirroredBindingValue(ctx, fctx, name, wrapCallableIdx)) {
        emitMirroredBindingDefine(ctx, fctx, name, globalLocal, setIdx, defineIdx);
      }
    });
  }
}

/**
 * Leave `name`'s current value on the stack as an externref, or emit nothing and answer false when the module holds
 * no value under that name.
 */
function emitMirroredBindingValue(
  ctx: CodegenContext,
  fctx: FunctionContext,
  name: string,
  wrapCallableIdx: number | undefined,
): boolean {
  let valueType: ValType | null = null;
  let needsAotAdapter = false;
  let wrapGlobalName: string | undefined;
  if (ctx.topLevelFunctionNames.has(name)) {
    const liveGlobalIdx = ctx.liveFuncBindingGlobals?.has(name) ? ctx.moduleGlobals.get(name) : undefined;
    if (liveGlobalIdx !== undefined) {
      fctx.body.push({ op: "global.get", index: liveGlobalIdx });
      valueType = { kind: "externref" };
    } else {
      const funcIdx = ctx.funcMap.get(name);
      const declaration = funcIdx === undefined ? undefined : topLevelFunctionDeclarationFor(ctx, name, funcIdx);
      if (declaration && funcIdx !== undefined) {
        const isOrdinary =
          declaration.asteriskToken === undefined &&
          !(declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false);
        valueType = runtimeEvalPushPublishesCachedFunctionValues(ctx)
          ? emitCachedFuncClosureAccess(ctx, fctx, name, funcIdx, isOrdinary)
          : emitFuncRefAsClosure(ctx, fctx, name, funcIdx, isOrdinary);
        needsAotAdapter = true;
      }
    }
  } else {
    const globalIdx = ctx.moduleGlobals.get(name);
    if (globalIdx !== undefined) {
      fctx.body.push({ op: "global.get", index: globalIdx });
      valueType = ctx.mod.globals[localGlobalIdx(ctx, globalIdx)]?.type ?? { kind: "externref" };
      // (#4307) `var f = function () {…}` at script scope is a plain module
      // global, not a `topLevelFunctionNames` declaration, so the AOT-callable
      // adapter above never ran for it and the closure crossed raw. Wrap it
      // and write the carrier BACK into the global: a per-push wrap would mint
      // a fresh carrier on every provider entry and break `f === f` across two
      // evaluations, exactly the way a live function binding avoids by holding
      // its carrier in the module global permanently (declarations.ts, #2928).
      // Externref-typed globals only — a typed closure global would reject the
      // store, and its AOT reads are static enough not to need the carrier.
      if (valueType.kind === "externref") wrapGlobalName = name;
    } else if (RUNTIME_EVAL_INTRINSIC_GLOBALS.includes(name) || RUNTIME_EVAL_INTRINSIC_VALUE_GLOBALS.includes(name)) {
      // Provider-originated native Error payloads cross as externrefs. Give
      // this module the structurally canonical `$Error_struct` and register
      // each ctor as an emitted family member even when AOT never constructs
      // one itself. `fillExternGetErrorProps` uses that membership to add the
      // dynamic `name`/`message`/`constructor` arms, so
      // `assert.throws(Expected, callback)` observes the caller's canonical
      // constructor identity after the exception-tag bridge rethrows here.
      if (isWasiErrorName(name)) emitWasiErrorConstructor(ctx, name, 1);
      // The runtime provider is a separate zero-import module, so its own
      // lazily reified Error constructor carrier is not identity-equal to
      // the caller realm's carrier. Seed the caller's canonical singleton
      // onto the shared global object before eval/new Function enters the
      // provider. First-class reads such as `assert.throws(ReferenceError,
      // fn)` then preserve constructor identity across the module seam.
      valueType = emitBuiltinNamespaceObject(ctx, fctx, name);
    }
  }
  if (valueType === null) return false;
  if (valueType.kind !== "externref") coerceType(ctx, fctx, valueType, { kind: "externref" });
  if (needsAotAdapter) {
    emitRuntimeEvalAotCallableAdapter(ctx, fctx);
  }
  const liveWrapGlobalIdx = wrapGlobalName === undefined ? undefined : ctx.moduleGlobals.get(wrapGlobalName);
  if (liveWrapGlobalIdx !== undefined) {
    fctx.body.push(
      { op: "call", funcIdx: ctx.funcMap.get(RUNTIME_EVAL_WRAP_CALLABLE) ?? wrapCallableIdx! },
      { op: "global.set", index: liveWrapGlobalIdx },
      { op: "global.get", index: liveWrapGlobalIdx },
    );
  }
  return true;
}

/** Define the value on the stack as the global object's `name` property. */
function emitMirroredBindingDefine(
  ctx: CodegenContext,
  fctx: FunctionContext,
  name: string,
  globalLocal: number,
  setIdx: number,
  defineIdx: number | undefined,
): void {
  const valueLocal = allocLocal(fctx, `__runtime_eval_global_${name}_${fctx.locals.length}`, {
    kind: "externref",
  });
  fctx.body.push({ op: "local.set", index: valueLocal }, { op: "local.get", index: globalLocal });
  emitGlobalEnvironmentKey(ctx, fctx, name);
  fctx.body.push({ op: "local.get", index: valueLocal });
  const isScriptBinding = (ctx.globalObjectVarBindings?.has(name) ?? false) || ctx.topLevelFunctionNames.has(name);
  const liveDefineIdx = ctx.funcMap.get("__defineProperty_value") ?? defineIdx;
  if (liveDefineIdx !== undefined) {
    // ScriptDeclarationInstantiation creates top-level var/function bindings
    // as writable+enumerable but non-configurable. Intrinsic constructors are
    // writable+non-enumerable+configurable. The has-value bit updates the
    // current value on later entries, while leaving the "specified" bits
    // clear preserves any existing attributes.
    // Script bindings also specify configurable:false. The compiler may have
    // already mirrored the module global through an ordinary set before the
    // first eval entry; making this transition explicit repairs that
    // synthetic configurable property to the descriptor ScriptDeclaration-
    // Instantiation created conceptually. Writable/enumerable stay
    // unspecified on updates so user changes to those attributes survive.
    // §9.1.1.4.16 is a SCRIPT rule. A MODULE's top-level function/var
    // bindings are not global-object properties at all, so stamping
    // `configurable: false` onto the eval mirror is not the spec attribute —
    // it is a fabricated one, and it takes the name away from the program.
    // Its own `Object.defineProperty(globalThis, name, {configurable: true})`
    // then throws `Cannot redefine property`, inside `__module_init`, so
    // nothing in the module runs. The upstream-suite shim installs
    // `beforeEach`/`beforeAll`/`afterEach`/`afterAll` in exactly that shape.
    // HOST LANE ONLY. On the JS host the global environment object IS the
    // real `globalThis`, so the program's own
    // `Object.defineProperty(globalThis, name, …)` competes with the mirror —
    // that is the conflict being fixed. Standalone/WASI mirror onto a
    // synthesized carrier the program never defines properties on, and the
    // quickjs eval-provider's build-time canary proves the existing
    // attributes are load-bearing there: widening them made its inward
    // membrane probe throw (`membraneProbe() returned -1, expected 4321`).
    // Leaving those lanes byte-identical keeps the fix to the lane whose
    // defect is actually observed.
    // (#6474) Bit 6 on the script-binding word: on the FIRST definition apply
    // §9.1.1.4.16's `{writable: true, enumerable: true}`; on a later refresh
    // keep them unspecified, exactly as before. Without it the first mirror
    // define created a NON-writable global var binding (unspecified defaults
    // to false on creation) and the second refresh threw
    // `Cannot redefine property` carrying the new value into it. Latent until
    // a script-goal consumer whose var was not already mirrored hit it — two
    // `language/statements/with` rows in the linked lane.
    // Host lane only, like `moduleOwnsTheName` above: standalone/WASI mirror
    // onto a synthesized carrier and decode the flag word in wasm, so they
    // stay byte-identical.
    const createWithSpecDefaults = 0;
    const attributes = isScriptBinding ? createWithSpecDefaults | 0x23 : 0x05;
    fctx.body.push(
      { op: "f64.const", value: 0x80 | attributes },
      { op: "call", funcIdx: liveDefineIdx },
      { op: "drop" },
    );
  } else {
    fctx.body.push({ op: "call", funcIdx: ctx.funcMap.get("__extern_set") ?? setIdx });
  }
}

/**
 * (#6985) Out-of-line helpers for the pull direction. The pull helper used to
 * inline, per script-global binding, the realm read (which the native-first
 * regime expands into an inline property fast path), the provider-carrier
 * decode, the interpreted-callable adapter and the externref->typed
 * coercion: ~7.5 locals and ~170 lines of nested `if` per name, 8,989 locals
 * in ONE function for lodash-es. Binaryen's `coalesce-locals` interference
 * graph is quadratic in that, and `-O4` (which re-runs it inside
 * `inlining-optimizing`) blew the 600 s npm-compat budget. Each helper is
 * emitted once per module (per target type for the coercion), so the pull
 * body stays a flat `get; call; call; global.set` sequence with one local.
 */
function ensureRuntimeEvalPullHelper(
  ctx: CodegenContext,
  name: string,
  params: ValType[],
  result: ValType,
  emit: (fctx: FunctionContext) => void,
): number {
  const existing = ctx.funcMap.get(name);
  if (existing !== undefined) return existing;
  const fctx = runtimeEvalSyncFunctionContext(ctx, name);
  fctx.params = params.map((type, i) => ({ name: `p${i}`, type }));
  fctx.returnType = result;
  const funcIdx = mintDefinedFunc(ctx);
  // Attach the body array before populating it so late-import / global index
  // fixups that run while the helper is built still reach its instructions.
  pushDefinedFunc(ctx, funcIdx, {
    name,
    typeIdx: addFuncType(ctx, params, [result]),
    locals: fctx.locals,
    body: fctx.body,
    exported: false,
  });
  ctx.funcMap.set(name, funcIdx);
  fctx.body.push(...params.map((_, i): Instr => ({ op: "local.get", index: i })));
  emit(fctx);
  return funcIdx;
}

/** `(externref) -> externref`: provider-carrier unwrap, then adapt an
 * interpreted closure. Ordinary values pass through byte-for-byte. */
function emitRuntimeEvalPullDecodeCall(ctx: CodegenContext, fctx: FunctionContext): void {
  const externref: ValType = { kind: "externref" };
  ensureRuntimeEvalPullHelper(ctx, RUNTIME_EVAL_PULL_VALUE, [externref], externref, (helper) => {
    emitRuntimeEvalSharedValueUnwrap(ctx, helper);
    emitRuntimeEvalInterpretedCallableAdapterIfCallable(ctx, helper);
  });
  fctx.body.push({ op: "call", funcIdx: ctx.funcMap.get(RUNTIME_EVAL_PULL_VALUE)! });
}

/** `(realm, key) -> externref`: `__extern_get` followed by the decode. The
 * decode is emitted INLINE here rather than as a call to the value helper: a
 * body of just `get; call; call` is cheaper than its own call site by the
 * user-function inliner's cost model (`ir-inline.ts`, "specialised" rule),
 * which would copy it back into the pull body at every name. */
function emitRuntimeEvalPullReadCall(ctx: CodegenContext, fctx: FunctionContext, getIdx: number): void {
  const externref: ValType = { kind: "externref" };
  ensureRuntimeEvalPullHelper(ctx, RUNTIME_EVAL_PULL_READ, [externref, externref], externref, (helper) => {
    helper.body.push({ op: "call", funcIdx: ctx.funcMap.get("__extern_get") ?? getIdx });
    emitRuntimeEvalSharedValueUnwrap(ctx, helper);
    emitRuntimeEvalInterpretedCallableAdapterIfCallable(ctx, helper);
  });
  fctx.body.push({ op: "call", funcIdx: ctx.funcMap.get(RUNTIME_EVAL_PULL_READ)! });
}

/** externref -> `target`, one helper per distinct target type. */
function emitRuntimeEvalPullCoerceCall(ctx: CodegenContext, fctx: FunctionContext, target: ValType): void {
  if (target.kind === "externref") return;
  const name = `${RUNTIME_EVAL_PULL_COERCE}_${JSON.stringify(target).replace(/[^A-Za-z0-9]+/g, "_")}`;
  ensureRuntimeEvalPullHelper(ctx, name, [{ kind: "externref" }], target, (helper) =>
    coerceType(ctx, helper, { kind: "externref" }, target),
  );
  fctx.body.push({ op: "call", funcIdx: ctx.funcMap.get(name)! });
}

function emitRuntimeEvalGlobalBindingPullBody(ctx: CodegenContext, fctx: FunctionContext): void {
  const names = runtimeEvalGlobalBindingNames(ctx).filter(
    (name) => ctx.moduleGlobals.has(name) || runtimeEvalMirrorsPerSource(ctx, name),
  );
  const lexicalNames = runtimeEvalGlobalLexicalBindingNames(ctx).filter((name) => ctx.moduleGlobals.has(name));
  if (names.length === 0 && lexicalNames.length === 0) return;
  for (const name of lexicalNames) {
    const sourceGlobalIdx = ctx.moduleGlobals.get(name);
    if (sourceGlobalIdx === undefined) continue;
    const { globalIdx: cellGlobalIdx, refCellTypeIdx } = ensureRuntimeEvalGlobalLexicalCell(ctx, name);
    const sourceType = ctx.mod.globals[localGlobalIdx(ctx, sourceGlobalIdx)]?.type ?? { kind: "externref" };
    fctx.body.push(
      { op: "global.get", index: cellGlobalIdx },
      // Every runtime call executes the push helper first, which lazily
      // materializes this persistent cell. A null here is therefore an ABI
      // invariant violation and should trap rather than silently lose a write.
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: refCellTypeIdx, fieldIdx: 0 },
    );
    emitRuntimeEvalPullDecodeCall(ctx, fctx);
    emitRuntimeEvalPullCoerceCall(ctx, fctx, sourceType);
    fctx.body.push({ op: "global.set", index: sourceGlobalIdx });
  }
  if (names.length === 0) return;
  const getIdx = ensureGlobalEnvironmentOperation(ctx, fctx, "__extern_get");
  if (getIdx === undefined || emitGlobalEnvironmentObject(ctx, fctx) === null) return;
  const globalLocal = allocLocal(fctx, `__runtime_eval_global_${fctx.locals.length}`, { kind: "externref" });
  fctx.body.push({ op: "local.set", index: globalLocal });
  for (const name of names) {
    emitPerSourceArms(ctx, fctx, name, () => emitMirroredBindingPull(ctx, fctx, name, globalLocal, getIdx));
  }
}

/** Read the global object's `name` back into the module global the name shows now, coerced to that global's type. */
function emitMirroredBindingPull(
  ctx: CodegenContext,
  fctx: FunctionContext,
  name: string,
  globalLocal: number,
  getIdx: number,
): void {
  const globalIdx = ctx.moduleGlobals.get(name);
  if (globalIdx === undefined) return;
  const globalType = ctx.mod.globals[localGlobalIdx(ctx, globalIdx)]?.type ?? { kind: "externref" };
  fctx.body.push({ op: "local.get", index: globalLocal });
  emitGlobalEnvironmentKey(ctx, fctx, name);
  // Eval may assign an interpreted function to any existing script-global
  // binding, including a `var` whose initial value was not callable. The
  // shared decoder adapts by the runtime carrier shape rather than by the
  // declaration's static kind; ordinary values and caller-owned AOT
  // carriers pass through byte-for-byte.
  emitRuntimeEvalPullReadCall(ctx, fctx, getIdx);
  emitRuntimeEvalPullCoerceCall(ctx, fctx, globalType);
  fctx.body.push({ op: "global.set", index: ctx.moduleGlobals.get(name) ?? globalIdx });
}

/**
 * (#7632) Reserve the push/pull helpers at their first caller, but fill them only from settled bindings: an emitter
 * reached during declaration collection would otherwise publish the static function value instead of its live
 * `$__mod_` global and pull nothing back. The fill runs once, at whichever of reservation and settlement comes second.
 */
function ensureRuntimeEvalGlobalBindingSync(ctx: CodegenContext): void {
  if (ctx.runtimeEvalGlobalSyncReserved) return;
  reserveRuntimeEvalGlobalBindingSync(ctx);
  if (ctx.runtimeEvalGlobalBindingsSettled) fillRuntimeEvalGlobalBindingSync(ctx);
}

/** The eval-visible bindings and their globals are final: no later pass may add a name or retype its global. */
export function settleRuntimeEvalGlobalBindings(ctx: CodegenContext): void {
  ctx.runtimeEvalGlobalBindingsSettled = true;
  if (ctx.runtimeEvalGlobalSyncReserved) fillRuntimeEvalGlobalBindingSync(ctx);
}

function fillRuntimeEvalGlobalBindingSync(ctx: CodegenContext): void {
  const pushFctx = runtimeEvalSyncFunctionContext(ctx, RUNTIME_EVAL_PUSH_GLOBALS);
  emitRuntimeEvalGlobalBindingPushBody(ctx, pushFctx);
  const pullFctx = runtimeEvalSyncFunctionContext(ctx, RUNTIME_EVAL_PULL_GLOBALS);
  emitRuntimeEvalGlobalBindingPullBody(ctx, pullFctx);
  const pushFn = definedFuncAt(ctx, ctx.funcMap.get(RUNTIME_EVAL_PUSH_GLOBALS)!);
  const pullFn = definedFuncAt(ctx, ctx.funcMap.get(RUNTIME_EVAL_PULL_GLOBALS)!);
  if (pushFn) {
    pushFn.locals = pushFctx.locals;
    pushFn.body = pushFctx.body;
  }
  if (pullFn) {
    pullFn.locals = pullFctx.locals;
    pullFn.body = pullFctx.body;
  }
  refreshRuntimeEvalCallableTrampolines(ctx);
}

/** Materialize source-level script var/function bindings on the native realm
 * object before interpreted global code runs. The AOT compiler normally keeps
 * these values in Wasm locals/globals, while indirect eval and Function bodies
 * correctly resolve them through GlobalEnvironmentRecord. Seeding the shared
 * object closes the AOT→interpreter visibility half without exposing compiler
 * helper globals or requiring a second provider-side callable ABI. Marks the
 * provider active under `tag`; answers the local holding the caller's tag, which
 * the exit restores, or undefined when no source is tagged (#7644). */
export function emitRuntimeEvalGlobalBindingSeed(
  ctx: CodegenContext,
  fctx: FunctionContext,
  tag: number,
): number | undefined {
  if (!runtimeEvalProviderLinkable(ctx)) return undefined;
  ensureRuntimeEvalGlobalBindingSync(ctx);
  // (#7644) With tags in use the tag is set before the push, which mirrors the entering source's bindings.
  const savedTagLocal = emitRuntimeEvalTagEnter(ctx, fctx, tag);
  const pushIdx = ctx.funcMap.get(RUNTIME_EVAL_PUSH_GLOBALS);
  if (pushIdx !== undefined) fctx.body.push({ op: "call", funcIdx: pushIdx });
  if (savedTagLocal === undefined) emitRuntimeEvalProviderActive(ctx, fctx, RUNTIME_EVAL_SHARED_TAG);
  return savedTagLocal;
}

/** (#7106 A2) Each global-scope provider entry, by its source-argument count. */
const RUNTIME_EVAL_GLOBAL_ENTRY_ARITY = {
  __runtime_indirect_eval: 1,
  __runtime_script_eval: 1,
  __runtime_new_function: 2,
} as const;
export type RuntimeEvalGlobalEntry = keyof typeof RUNTIME_EVAL_GLOBAL_ENTRY_ARITY;

/** The support function's name: the entry without its `__runtime_` prefix. */
function runtimeEvalGlobalCallName(entry: RuntimeEvalGlobalEntry): string {
  return `__runtime_eval_global_call_${entry.slice("__runtime_".length)}`;
}

/**
 * (#7106 A2) The one support function for a global-scope provider entry,
 * `(source…: externref) -> externref`: publish the script bindings and mark
 * the provider active (`emitRuntimeEvalGlobalBindingSeed`), append the realm's
 * global environment object, call the entry, then pull the bindings back and
 * unwrap the result envelope (`emitRuntimeEvalResultUnwrap`). Callers evaluate
 * the sources first, so the push observes every side effect of the arguments
 * (§19.2.1.1: the argument is evaluated before PerformEval). `undefined` when
 * the entry cannot link.
 */
export function ensureRuntimeEvalGlobalCall(ctx: CodegenContext, entry: RuntimeEvalGlobalEntry): number | undefined {
  const name = runtimeEvalGlobalCallName(entry);
  const existing = ctx.funcMap.get(name);
  if (existing !== undefined) return existing;
  // Every legacy site seeds the callable carrier before calling here and refuses
  // when it cannot; an IR site has no legacy frame, so seed (and refuse) here.
  // A no-op once seeded; the detached context discards the seed's dead closure.
  if (!ensureRuntimeEvalCallableCarrier(ctx, runtimeEvalSyncFunctionContext(ctx, name))) return undefined;
  const externref: ValType = { kind: "externref" };
  const sources = new Array<ValType>(RUNTIME_EVAL_GLOBAL_ENTRY_ARITY[entry]).fill(externref);
  const importIdx = ensureLateImport(ctx, entry, [...sources, externref], [externref], RUNTIME_EVAL_IMPORT_MODULE);
  flushLateImportShifts(ctx, null);
  if (importIdx === undefined) return undefined;
  const funcIdx = mintDefinedFunc(ctx);
  const typeIdx = addFuncType(ctx, sources, [externref]);
  pushDefinedFunc(ctx, funcIdx, { name, typeIdx, locals: [], body: [], exported: false });
  ctx.funcMap.set(name, funcIdx);
  const fctx = runtimeEvalSyncFunctionContext(ctx, name, sources);
  const savedTagLocal = emitRuntimeEvalGlobalBindingSeed(ctx, fctx, RUNTIME_EVAL_SHARED_TAG);
  const callStart = fctx.body.length;
  sources.forEach((_, index) => fctx.body.push({ op: "local.get", index }));
  if (emitGlobalEnvironmentObject(ctx, fctx) === null) fctx.body.push({ op: "ref.null.extern" });
  fctx.body.push({ op: "call", funcIdx: ctx.funcMap.get(entry) ?? importIdx });
  emitRuntimeEvalRestoreOnUnwind(ctx, fctx, callStart, savedTagLocal);
  emitRuntimeEvalResultUnwrap(ctx, fctx, savedTagLocal);
  definedFuncAt(ctx, ctx.funcMap.get(name)!)!.locals = fctx.locals;
  return ctx.funcMap.get(name);
}

/** Per compile, each global eval statement's answer: a literal Script is parsed once, not per query. */
const providerOwnedGlobalEvals = new WeakMap<CodegenContext, WeakMap<ts.CallExpression, boolean>>();

/**
 * (#7106 A2c) Does a global-scope eval statement (`exactGlobalEvalStatement`)
 * lower through the global support function? Only for a literal indirect eval,
 * or a sloppy direct eval running at script global, whose Script legacy can
 * only hand to the provider: it parses, raises no static SyntaxError and
 * declares a global var (`providerOwnsEvalDeclarations`). Any other literal may
 * fold, so it stays with the direct frontend. The site is the one the
 * runtime-eval boundary plan recorded; this never re-detects eval syntax. The
 * selector, `moduleInitCrossesEvalBoundary` and the IR resolver all read this answer.
 */
export function runtimeEvalOwnsGlobalEval(ctx: CodegenContext, call: ts.CallExpression): boolean {
  const answers = providerOwnedGlobalEvals.get(ctx) ?? new WeakMap<ts.CallExpression, boolean>();
  providerOwnedGlobalEvals.set(ctx, answers);
  let answer = answers.get(call);
  if (answer === undefined) answers.set(call, (answer = decideRuntimeEvalOwnsGlobalEval(ctx, call)));
  return answer;
}

function decideRuntimeEvalOwnsGlobalEval(ctx: CodegenContext, call: ts.CallExpression): boolean {
  const shape = exactGlobalEvalStatement(call);
  if (!shape || !runtimeEvalPushPublishesCachedFunctionValues(ctx) || isRuntimeEvalProviderAbsent(ctx)) return false;
  if (!runtimeEvalProviderLinkable(ctx)) return false; // (#6979 S7-c) WASI keeps the #4195 refusal
  if (shape.direct && !directEvalRunsAtScriptGlobal(call, ctx)) return false;
  const start = call.getStart();
  const site = ctx.runtimeEvalBoundaryPlan?.sites.find((entry) => entry.start === start && entry.end === call.end);
  if (site?.literalSource === undefined || (site.kind !== "indirect-eval" && site.kind !== "direct-eval")) {
    return false;
  }
  const script = parseEvalScript(ctx, call, shape.direct, site.literalSource);
  const names = foldedEvalDeclarationNames(script.sourceFile);
  const thrown = foldedEvalStaticSyntaxError(call, shape.direct, script, names, ctx.globalLexicalBindings ?? new Set());
  return thrown === undefined && providerOwnsEvalDeclarations(script, names, true);
}

/**
 * The callee of a call `runtimeEvalOwnsGlobalEval` admits, linked now so it
 * exists before any IR body is emitted: the indirect-eval support function,
 * which a sloppy script-global direct eval shares. `undefined` for any other
 * call, or when the support function cannot link.
 */
export function linkRuntimeEvalGlobalEval(ctx: CodegenContext, call: ts.CallExpression): string | undefined {
  const entry = "__runtime_indirect_eval";
  if (!runtimeEvalOwnsGlobalEval(ctx, call)) return undefined;
  return ensureRuntimeEvalGlobalCall(ctx, entry) === undefined ? undefined : runtimeEvalGlobalCallName(entry);
}

/**
 * Unwrap the provider's `[ok, value]` result vector. A provider-side throw uses
 * that vector because Wasm exception tags are module instances, not
 * structurally canonical values: throwing the provider's private tag directly
 * cannot be caught by the user module. Re-throwing `value` through the caller's
 * own tag restores ordinary AOT try/catch behavior. The vector is intentional:
 * unlike a source-inferred plain object, the canonical externref vec carrier is
 * structurally shared by both modules.
 */
export function emitRuntimeEvalResultUnwrap(
  ctx: CodegenContext,
  fctx: FunctionContext,
  savedTagLocal: number | undefined,
): ValType {
  const envelopeLocal = allocLocal(fctx, `__runtime_eval_result_${fctx.locals.length}`, { kind: "externref" });
  fctx.body.push({ op: "local.set", index: envelopeLocal });
  ensureRuntimeEvalGlobalBindingSync(ctx);
  fctx.body.push(...runtimeEvalProviderExit(ctx, savedTagLocal));

  const externref: ValType = { kind: "externref" };
  const getIdx = ensureLateImport(ctx, "__extern_get_idx", [externref, { kind: "f64" }], [externref]);
  const truthyIdx = ensureLateImport(ctx, "__is_truthy", [externref], [{ kind: "i32" }]);
  flushLateImportShifts(ctx, fctx);
  const liveGetIdx = ctx.funcMap.get("__extern_get_idx") ?? getIdx;
  const liveTruthyIdx = ctx.funcMap.get("__is_truthy") ?? truthyIdx;
  if (liveGetIdx === undefined || liveTruthyIdx === undefined) {
    fctx.body.push({ op: "ref.null.extern" });
    return externref;
  }

  // Primitive boxes belong to the module that created them. Decode the
  // provider's canonical value before branching so BOTH successful values and
  // thrown payloads cross as caller-local representations.
  ensureAnyHelpers(ctx);
  const getField = (index: 0 | 1 | 2): Instr[] => [
    { op: "local.get", index: envelopeLocal },
    { op: "f64.const", value: index },
    { op: "call", funcIdx: liveGetIdx },
  ];
  fctx.body.push(...getField(1), ...buildRuntimeEvalValueUnwrap(ctx, fctx.locals, fctx.params.length));
  const decodedLocal = allocLocal(fctx, `__runtime_eval_decoded_${fctx.locals.length}`, externref);
  fctx.body.push({ op: "local.set", index: decodedLocal });

  fctx.body.push(...getField(0), { op: "call", funcIdx: liveTruthyIdx });
  fctx.body.push({
    op: "if",
    blockType: { kind: "val", type: externref },
    then: [{ op: "local.get", index: decodedLocal }],
    else: [
      { op: "local.get", index: decodedLocal },
      { op: "throw", tagIdx: ensureExnTag(ctx) },
    ],
  });
  return externref;
}

/**
 * (#4307) Carrier-wrap a direct-eval binding cell IN PLACE when its current
 * value is a raw module-local closure.
 *
 * In-place rather than wrapping a copy, for two reasons: the cell IS the
 * interpreter's write-back target, so a copy would silently drop assignments
 * made inside the evaluated source; and the carrier is itself AOT-callable
 * (`__apply_closure`'s #2928 arm, `__call_fn_method_N`'s #4197 front-guard, and
 * `emitRuntimeEvalCarrierUnwrapAny` on the static closure-call fast path), so
 * the compiled side keeps calling the binding normally afterwards. The helper
 * is a no-op for every non-closure value AND for a value that is already a
 * carrier, which is what keeps reference identity stable across evaluations.
 */
function directEvalCellWrapInstrs(
  ctx: CodegenContext,
  cellLocal: number,
  cellTypeIdx: number,
  wrapCallableIdx: number,
): Instr[] {
  // A cell local can legitimately still be null here (`arguments` in a function
  // that never materialized it), so the null test is required — a bare
  // `ref.as_non_null` traps on that path.
  return [
    { op: "local.get", index: cellLocal },
    { op: "ref.is_null" },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: cellLocal },
        { op: "ref.as_non_null" },
        { op: "local.get", index: cellLocal },
        { op: "ref.as_non_null" },
        { op: "struct.get", typeIdx: cellTypeIdx, fieldIdx: 0 },
        { op: "call", funcIdx: ctx.funcMap.get(RUNTIME_EVAL_WRAP_CALLABLE) ?? wrapCallableIdx },
        { op: "struct.set", typeIdx: cellTypeIdx, fieldIdx: 0 },
      ],
    },
  ];
}

/**
 * Direct eval route. The caller supplies three name/cell vector
 * pairs: a persistent current-activation environment, fresh call-site lexical
 * shadows, and captured outer bindings. Standalone links those records into
 * its runtime provider. The opt-in JS-host lane sends the same canonical cells
 * to a main-realm bridge; an isolated evaluator sees only opaque binding ids.
 */
export function emitStandaloneDirectEvalRuntime(
  ctx: CodegenContext,
  fctx: FunctionContext,
  call: ts.CallExpression,
): ValType | undefined {
  if (!runtimeEvalProviderLinkable(ctx)) return undefined;
  const args = call.arguments;
  if (args.length === 0) {
    emitUndefined(ctx, fctx);
    return { kind: "externref" };
  }

  const callerStrict = isStrictContext(call, ctx.inferModuleStrictArguments);
  const externref: ValType = { kind: "externref" };
  if (!callerStrict) {
    ensureLateImport(ctx, "__extern_is_undefined", [externref], [{ kind: "i32" }]);
    flushLateImportShifts(ctx, fctx);
  }
  const savedTagLocal = emitRuntimeEvalGlobalBindingSeed(ctx, fctx, runtimeEvalSourceTag(ctx, call.getSourceFile()));

  // Register the builders before emitting argument expressions: doing so can
  // mint functions, and keeping that mutation ahead of the call operands makes
  // late-index repair straightforward.
  ensureObjVecBuilders(ctx);
  const bindings = currentDirectEvalBindings(ctx, fctx);
  for (const layer of [bindings.activation, bindings.lexical, bindings.outer]) {
    for (const binding of layer) addStringConstantGlobal(ctx, binding.name);
  }
  const functionScopedCaller = directEvalCallerIsFunctionScoped(call);
  if (functionScopedCaller) addStringConstantGlobal(ctx, RUNTIME_EVAL_NON_GLOBAL_SENTINEL);

  const sourceLocal = allocLocal(fctx, `__runtime_direct_eval_source_${fctx.locals.length}`, externref);
  const sourceType = compileExpression(ctx, fctx, args[0]!);
  if (sourceType === null) {
    emitUndefined(ctx, fctx);
  } else if (sourceType.kind !== "externref") {
    coerceType(ctx, fctx, sourceType, externref);
  }
  fctx.body.push({ op: "local.set", index: sourceLocal });
  for (let i = 1; i < args.length; i++) {
    const extraType = compileExpression(ctx, fctx, args[i]!);
    if (extraType !== null) fctx.body.push({ op: "drop" });
  }

  // Argument compilation may add late imports and shift defined function
  // indices. funcMap is the authoritative post-shift lookup.
  const objVecNewIdx = ctx.funcMap.get("__objvec_new")!;
  const objVecPushIdx = ctx.funcMap.get("__objvec_push")!;

  const wrapCallableIdx = ensureRuntimeEvalCallableWrapHelper(ctx);
  const bindingPushInstrs = (namesLocal: number, slotsLocal: number, layer: typeof bindings.activation): Instr[] => {
    const instrs: Instr[] = [];
    const cellTypeIdx = fctx.directEvalRefCellTypeIdx;
    for (const binding of layer) {
      if (cellTypeIdx !== undefined && wrapCallableIdx !== undefined) {
        instrs.push(...directEvalCellWrapInstrs(ctx, binding.cellLocal, cellTypeIdx, wrapCallableIdx));
      }
      instrs.push(
        { op: "local.get", index: namesLocal },
        ...stringConstantExternrefInstrs(ctx, binding.name),
        { op: "call", funcIdx: objVecPushIdx },
        { op: "local.get", index: slotsLocal },
        { op: "local.get", index: binding.cellLocal },
        { op: "extern.convert_any" },
        { op: "call", funcIdx: objVecPushIdx },
      );
    }
    return instrs;
  };

  const freshLayer = (label: string, layer: typeof bindings.activation): [number, number] => {
    const namesLocal = allocLocal(fctx, `__runtime_direct_eval_${label}_names_${fctx.locals.length}`, externref);
    const slotsLocal = allocLocal(fctx, `__runtime_direct_eval_${label}_slots_${fctx.locals.length}`, externref);
    fctx.body.push(
      { op: "call", funcIdx: objVecNewIdx },
      { op: "local.set", index: namesLocal },
      { op: "call", funcIdx: objVecNewIdx },
      { op: "local.set", index: slotsLocal },
      ...bindingPushInstrs(namesLocal, slotsLocal, layer),
    );
    return [namesLocal, slotsLocal];
  };
  const state = emitEnsureDirectEvalActivationStatePoolInitialized(ctx, fctx);
  const stateCellTypeIdx = state.cellTypeIdx;
  fctx.directEvalRefCellTypeIdx = stateCellTypeIdx;
  const activationStatePoolLocal = state.poolLocal;

  const [activationNamesLocal, activationSlotsLocal] = freshLayer("activation_seed", bindings.activation);
  // (#4308 slice C) The caller-kind sentinel. Its cell is FRESH rather than
  // borrowed from the state pool: nothing writes the sentinel binding, but a
  // shared cell would make that assumption load-bearing for the pool's own
  // name/value pairs.
  if (functionScopedCaller) {
    fctx.body.push(
      { op: "local.get", index: activationNamesLocal },
      ...stringConstantExternrefInstrs(ctx, RUNTIME_EVAL_NON_GLOBAL_SENTINEL),
      { op: "call", funcIdx: objVecPushIdx },
      { op: "local.get", index: activationSlotsLocal },
      { op: "ref.null.extern" },
      { op: "struct.new", typeIdx: stateCellTypeIdx },
      { op: "extern.convert_any" },
      { op: "call", funcIdx: objVecPushIdx },
    );
  }
  const [lexicalNamesLocal, lexicalSlotsLocal] = freshLayer("lexical", bindings.lexical);
  const [outerNamesLocal, outerSlotsLocal] = freshLayer("outer", bindings.outer);

  // Preserve the compiler's mapped-arguments decision at the interpreter
  // boundary. Each vector index corresponds to arguments[index] and carries
  // the canonical parameter binding name, or null when that index is
  // unmapped. Keep one vector local alive for the whole AOT activation: the
  // interpreter nulls entries after delete/defineProperty, and later eval/AOT
  // writes must observe that severed state instead of rebuilding the map.
  const mappedParamNamesLocal = allocLocal(
    fctx,
    `__runtime_direct_eval_mapped_param_names_${fctx.locals.length}`,
    externref,
  );
  const mappedArgsInfo = fctx.mappedArgsInfo;
  if (mappedArgsInfo) {
    if (mappedArgsInfo.runtimeMappedNamesLocalIdx === undefined) {
      mappedArgsInfo.runtimeMappedNamesLocalIdx = allocLocal(
        fctx,
        `__runtime_direct_eval_mapped_param_state_${fctx.locals.length}`,
        externref,
      );
    }
    const persistentMapLocal = mappedArgsInfo.runtimeMappedNamesLocalIdx;
    const initializeMap: Instr[] = [
      { op: "call", funcIdx: objVecNewIdx },
      { op: "local.set", index: persistentMapLocal },
    ];
    for (let i = 0; i < mappedArgsInfo.paramCount; i += 1) {
      const paramName = fctx.params[mappedArgsInfo.paramOffset + i]?.name;
      let duplicateLater = false;
      if (paramName !== undefined) {
        for (let j = i + 1; j < mappedArgsInfo.paramCount; j += 1) {
          if (fctx.params[mappedArgsInfo.paramOffset + j]?.name === paramName) {
            duplicateLater = true;
            break;
          }
        }
      }
      const isMapped = paramName !== undefined && !duplicateLater && !mappedArgsInfo.unmappedIndices?.has(i);
      initializeMap.push({ op: "local.get", index: persistentMapLocal });
      if (isMapped) {
        addStringConstantGlobal(ctx, paramName);
        initializeMap.push(
          { op: "local.get", index: mappedArgsInfo.argsLocalIdx },
          { op: "struct.get", typeIdx: mappedArgsInfo.vecTypeIdx, fieldIdx: 0 },
          { op: "i32.const", value: i },
          { op: "i32.gt_s" },
          {
            op: "if",
            blockType: { kind: "val", type: externref },
            then: stringConstantExternrefInstrs(ctx, paramName),
            else: [{ op: "ref.null.extern" }],
          },
        );
      } else {
        initializeMap.push({ op: "ref.null.extern" });
      }
      initializeMap.push({ op: "call", funcIdx: objVecPushIdx });
    }
    fctx.body.push(
      { op: "local.get", index: persistentMapLocal },
      { op: "ref.is_null" },
      { op: "if", blockType: { kind: "empty" }, then: initializeMap, else: [] },
      { op: "local.get", index: persistentMapLocal },
      { op: "local.set", index: mappedParamNamesLocal },
    );
  } else {
    fctx.body.push({ op: "call", funcIdx: objVecNewIdx }, { op: "local.set", index: mappedParamNamesLocal });
  }

  const callStart = fctx.body.length;
  fctx.body.push({ op: "local.get", index: sourceLocal });
  if (emitGlobalEnvironmentObject(ctx, fctx) === null) fctx.body.push({ op: "ref.null.extern" });
  const globalLocal = allocLocal(fctx, `__runtime_direct_eval_global_${fctx.locals.length}`, externref);
  fctx.body.push({ op: "local.tee", index: globalLocal });
  const thisType = compileExpression(ctx, fctx, ts.factory.createThis());
  if (thisType === null) {
    emitUndefined(ctx, fctx);
  } else if (thisType.kind !== "externref") {
    coerceType(ctx, fctx, thisType, externref);
  }
  if (!callerStrict) {
    const thisLocal = allocLocal(fctx, `__runtime_direct_eval_this_${fctx.locals.length}`, externref);
    const liveIsUndefinedIdx = ctx.funcMap.get("__extern_is_undefined");
    fctx.body.push({ op: "local.set", index: thisLocal }, { op: "local.get", index: thisLocal }, { op: "ref.is_null" });
    if (liveIsUndefinedIdx !== undefined) {
      fctx.body.push(
        { op: "local.get", index: thisLocal },
        { op: "call", funcIdx: liveIsUndefinedIdx },
        { op: "i32.or" },
      );
    }
    fctx.body.push({
      op: "if",
      blockType: { kind: "val", type: externref },
      then: [{ op: "local.get", index: globalLocal }],
      else: [{ op: "local.get", index: thisLocal }],
    });
  }
  fctx.body.push(
    { op: "local.get", index: activationStatePoolLocal },
    { op: "local.get", index: activationNamesLocal },
    { op: "local.get", index: activationSlotsLocal },
    { op: "local.get", index: lexicalNamesLocal },
    { op: "local.get", index: lexicalSlotsLocal },
    { op: "local.get", index: outerNamesLocal },
    { op: "local.get", index: outerSlotsLocal },
    { op: "i32.const", value: callerStrict ? 1 : 0 },
    { op: "local.get", index: mappedParamNamesLocal },
  );

  const importName = "__runtime_direct_eval";
  const evalIdx = ensureLateImport(
    ctx,
    importName,
    [
      externref,
      externref,
      externref,
      externref,
      externref,
      externref,
      externref,
      externref,
      externref,
      externref,
      { kind: "i32" },
      externref,
    ],
    [externref],
    RUNTIME_EVAL_IMPORT_MODULE,
  );
  flushLateImportShifts(ctx, fctx);
  if (evalIdx === undefined) {
    fctx.body.push(
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "drop" },
      { op: "ref.null.extern" },
      ...runtimeEvalTagRestore(ctx, savedTagLocal),
    );
    return externref;
  }
  const liveIdx = ctx.funcMap.get(importName) ?? evalIdx;
  fctx.body.push({ op: "call", funcIdx: liveIdx });
  emitRuntimeEvalRestoreOnUnwind(ctx, fctx, callStart, savedTagLocal);

  return emitRuntimeEvalResultUnwrap(ctx, fctx, savedTagLocal);
}

/**
 * (#4195) The user-facing wording for a dynamic-eval call that cannot be
 * served, chosen by the condition that actually applies.
 *
 * `--standalone` is the ONE no-JS-host target that supports dynamic eval — the
 * gate is `if (!the regime flag) return undefined` in this module, so a
 * standalone build emits the `js2wasm:runtime-eval` imports and never reaches
 * the refusal. Until this issue the refusal read "not supported in --target
 * standalone/wasi", which named the working flag as broken and sent at least
 * one user looking for a new release instead of a different target.
 *
 * `noJsHost()` is `wasi || standalone`, so the refusal IS reachable under
 * standalone — but only on a genuine provider-materialization failure, which
 * is a different condition and gets its own wording.
 */
export function dynamicEvalRefusalMessages(ctx: CodegenContext): { warning: string; thrown: string } {
  if (ctx.wasi) {
    return {
      warning:
        "Warning: dynamic eval is not supported by --target wasi — WASI has no " +
        "runtime-eval host to import, so this eval call throws at runtime. " +
        "Recompile with --standalone to emit the js2wasm:runtime-eval provider " +
        "imports instead, if your embedder can supply them " +
        "(tracking: runtime-eval goal, bytecode interpreter #2928)",
      thrown: "dynamic eval is not supported by --target wasi (#2928)",
    };
  }
  return {
    warning:
      "Warning: could not materialize the js2wasm:runtime-eval provider ABI for this " +
      "dynamic eval call, so it throws at runtime. --standalone normally supports " +
      "dynamic eval; reaching this path means the provider route bailed for this " +
      "call site (tracking: runtime-eval goal, bytecode interpreter #2928)",
    thrown: "dynamic eval provider ABI unavailable for this call site (#2928)",
  };
}
