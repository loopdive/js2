import { localGlobalIdx } from "../registry/imports.js";
import {
  initializeNativeGeneratorFunctionValue,
  nativeGeneratorFunctionValueNeedsResultBridge,
  nativeGeneratorFunctionValueWrapperResults,
} from "../generators-factory-prototype.js";
// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Funcref-as-closure wrapping for js2wasm.
 *
 * Extracted verbatim from `closures.ts` (issue #3270). Wraps a capture-carrying
 * nested function DECLARATION as a memoized closure struct + per-function
 * trampoline (`emitFuncRefAsClosure`), with its private memoized-instance
 * emitter (`emitMemoizedNestedFnClosure`), plus the canonical lazy function-value
 * accessor and allocation kernel shared with method trampolines. Depends on the extracted
 * funcref-wrapper-types registry.
 */

import type { ClosureInfo, CodegenContext, FunctionContext } from "../context/types.js";
import { ts } from "../../ts-api.js";
import { captureSourceSlot, expectsBoxedCaptureValue, pushBoxedTdzFlagRef } from "./capture-source-slot.js";
import type { FieldDef, Instr, LocalDef, ValType } from "../../ir/types.js";
import { allocLocal, getLocalType } from "../context/locals.js";
import { popBody, pushBody } from "../context/bodies.js";
import { getOrRegisterRefCellType } from "../index.js";
import { definedFuncAt, mintDefinedFunc, pushDefinedFunc } from "../func-space.js";
import { valTypesMatch } from "../shared.js";
import { promotedCaptureValueInstrs } from "./promoted-capture-value.js";
import {
  observeProgramAbiFunctionValue,
  sourceFunctionDeclarationForHandle,
} from "../program-abi-source-callable-planning.js";
import {
  emitCachedFuncClosureAccess,
  ensureFuncClosureSingleton,
  type FuncClosureSingleton,
} from "./method-trampolines.js";
import { addFuncType } from "../registry/types.js";
import { ensureCurrentThisGlobal } from "../statements/nested-declarations.js";
import { coercionInstrs } from "../type-coercion.js";
// (#4437) per-declaration `name` / §15.1.5 `length` carrier
import { ensureFnMetaSubtype, fnMetaSlot, registerFnMetaFamily } from "../function-instance-meta.js";
import { fnMetaSlotForMemberName } from "../function-instance-meta-methods.js"; // (#4440) static methods
import {
  CLOSURE_CAPTURE_FIELD_BASE,
  closureArityField,
  closureBagField,
  closureBagInitInstr,
  getFuncSignature,
  getOrCreateConstructibleFuncRefWrapperTypes,
  getOrCreateFuncRefWrapperTypes,
} from "./funcref-wrapper-types.js";
import { hasExplicitThisParameter } from "./func-value-callable-signature.js";
import { noteFunctionValueInhabitant } from "./closure-type-sources.js"; // (#6913)
import { publishNestedFnValueInstrs } from "../closure-prototype-edge.js";
import { neutralToGc } from "../../wasm/physical/neutral-to-gc.js"; // (#6987)

/**
 * (#5270 step 1.3) A `__fn_tramp_*` body is a PURE FORWARDER — it re-pushes the
 * closure ABI's arguments and calls the lifted function, with nothing after the
 * call. Its frame therefore must not survive: with a plain `call` the recursion
 * `f → __fn_tramp_f → f` grows two frames per iteration, so a self-recursive
 * function reached through its closure VALUE (`var eval = f; return eval(n-1)`)
 * overflows even when `f`'s own tail call is promoted. `return_call` replaces
 * the trampoline frame with the callee's, which is exactly what the forwarder
 * means.
 *
 * The promotion is NOT decided here (merge-queue park of PR #5534, 2026-09-03):
 * at mint time the callee's registered type can still be a placeholder — an
 * async function's `() -> ()` record is rewritten to `() -> externref` by
 * `rewriteFuncResultType` only after its body compiles — so a result match read
 * now is not a result match at emission. The trampoline is emitted with a plain
 * `call` and recorded in `ctx.trampolineForwarders`; `promoteTrampolineTailCalls`
 * re-decides against the FINAL types once the index spaces are frozen.
 */
function trampolineForwardCall(funcIdx: number): Instr {
  return { op: "call", funcIdx };
}

/**
 * (#5270 step 1.3, finalize) Promote each recorded trampoline's trailing
 * `call` to `return_call` when that is provably valid under the Wasm tail-call
 * rule: the callee's result list is IDENTICAL to the trampoline's own declared
 * results (same kind, same typeIdx, `ref` vs `ref null` distinguished). Because
 * the `call` is the LAST instruction of a body that already validates, the
 * operand stack at that point is exactly the callee's parameters over whatever
 * lies below — and `return_call` ignores everything below — so identical
 * results make the swap type-preserving with no further condition. Anything
 * else keeps the plain `call`, exactly as before #5270.
 *
 * Must run after every pass that can retype a function or edit a body
 * (`rewriteFuncResultType`, inlining, late-import shifts, `stackBalance`, the
 * extern.convert_any repair): it reads the final module and only rewrites the
 * opcode of one instruction.
 */
export function promoteTrampolineTailCalls(ctx: CodegenContext): void {
  for (const trampIdx of ctx.trampolineForwarders) {
    const tramp = definedFuncAt(ctx, trampIdx);
    const last = tramp?.body[tramp.body.length - 1];
    if (!tramp || !last || last.op !== "call") continue;
    const callee = definedFuncAt(ctx, last.funcIdx);
    const trampType = ctx.mod.types[tramp.typeIdx];
    const calleeType = callee ? ctx.mod.types[callee.typeIdx] : undefined;
    if (trampType?.kind !== "func" || calleeType?.kind !== "func") continue;
    const a = trampType.results;
    const b = calleeType.results;
    if (a.length === b.length && a.every((t, i) => valTypesMatch(t, b[i]!))) {
      tramp.body[tramp.body.length - 1] = { op: "return_call", funcIdx: last.funcIdx };
    }
  }
}

/**
 * (#2976) Emit the memoized, `ref.is_null`-guarded VALUE instance of a
 * capture-carrying nested function declaration:
 *
 *   local.get $memo
 *   ref.is_null
 *   if (empty)                       ;; first DYNAMIC reference only
 *     ref.func $tramp
 *     <capture pushes>               ;; unchanged from the per-site build
 *     struct.new $__fn_cap_<name>
 *     local.set $memo
 *   end
 *   local.get $memo
 *   ref.as_non_null
 *
 * The memo local is allocated once per enclosing activation
 * (`fctx.nestedFnClosureMemos`), so every reference yields the SAME struct
 * instance — `f === f` holds and sidecar/static writes (`f.resolve = fn`)
 * are visible through later references. The runtime guard (not a prologue
 * hoist, not compile-order memoization) is load-bearing twice over:
 *   - it preserves value-capture semantics — immutable captures copy their
 *     value at the first DYNAMIC reference, exactly where the old per-site
 *     build copied them (a prologue hoist would run before hoisted-over
 *     initializers);
 *   - it is control-flow-safe — with compile-order memoization, a reference
 *     in a runtime-skipped branch would leave a later branch reading an
 *     uninitialized local.
 * The capture-push block keeps its compile-time side effects (mutable-capture
 * boxing + localMap rebind, TDZ flag boxing) — they now occur while compiling
 * the guard arm, same net effect as before.
 */
function emitMemoizedNestedFnClosure(
  ctx: CodegenContext,
  fctx: FunctionContext,
  funcName: string,
  structTypeIdx: number,
  trampolineFuncIdx: number,
  nestedCaptures: NonNullable<ReturnType<CodegenContext["nestedFuncCaptures"]["get"]>>,
  tdzFlaggedNested: NonNullable<ReturnType<CodegenContext["nestedFuncCaptures"]["get"]>>,
  constructible: boolean,
  arity: number,
  /**
   * (#4437) The `$fnmeta` operand, when this closure's struct carries the slot.
   * Pushed LAST — the field is appended after `__constructible`, so the
   * `struct.new` operand order has to match or the emitter rejects it.
   */
  metaInit?: Instr[],
): void {
  const numCaptures = nestedCaptures.length;
  const numTdzFlags = tdzFlaggedNested.length;

  let memoLocal = fctx.nestedFnClosureMemos?.get(funcName);
  if (memoLocal === undefined) {
    memoLocal = allocLocal(fctx, `__fnmemo_${funcName}_${fctx.locals.length}`, {
      kind: "ref_null",
      typeIdx: structTypeIdx,
    });
    (fctx.nestedFnClosureMemos ??= new Map()).set(funcName, memoLocal);
  }

  const isSelfRef = fctx.name === funcName;
  // An identity-observed FunctionDeclaration has one stable lexical value,
  // materialized at its first dynamic use. A sibling closure that captures
  // that binding is itself such a use: reading the preallocated externref
  // local directly would otherwise snapshot its initial null value. Fill the
  // bindings BEFORE the guard, straight-line with this site: inside the
  // then-arm, each capture's own build nested the same fill for its captures,
  // so one reference emitted a copy per dependency path (#1058 — the checker's
  // mutually-referencing inner functions ran out of memory on this).
  if (!isSelfRef) {
    for (const cap of nestedCaptures) materializeHoistedFunctionValueBinding(ctx, fctx, cap.name, cap.mutable !== true);
  }

  fctx.body.push({ op: "local.get", index: memoLocal });
  fctx.body.push({ op: "ref.is_null" });

  // Build the construction sequence into the guard's then-arm.
  const savedBody = pushBody(fctx);

  // struct.new fields: func, (#3673) $arity, (#4241) $bag, cap0, cap1, ..., __tdz_*...
  fctx.body.push({ op: "ref.func", funcIdx: trampolineFuncIdx });
  fctx.body.push({ op: "i32.const", value: arity });
  fctx.body.push(closureBagInitInstr());
  // (#1312) Self-reference inside the lifted body of `funcName` itself —
  // e.g. `function next() { return call(next); }`. The captures are
  // already in scope as the leading params [0..numCaptures-1] of the
  // lifted fn (mutable captures arrive as boxed ref cells, immutable as
  // raw values). We re-push them by param index instead of trying to
  // dereference `cap.outerLocalIdx`, which points into a different
  // (outer) scope and yields garbage / null when reused inside the
  // current lifted body.
  for (let i = 0; i < nestedCaptures.length; i++) {
    const cap = nestedCaptures[i]!;
    if (isSelfRef) {
      // Captures arrive at param index `i` in the lifted fn (#1312).
      fctx.body.push({ op: "local.get", index: i });
      continue;
    }
    // (#2029 family A) Cross-fctx capture sourcing. `cap.outerLocalIdx` is a
    // slot in the function that DECLARED the nested fn; when this
    // materialization runs inside a DIFFERENT function (an object-literal
    // accessor body — the enclosing fn's locals are unreachable), baking it
    // emit-crashes ("local index out of range") or silently reads the wrong
    // local. `promoteAccessorCapturesToGlobals` promotes such captures to
    // module globals (shared ref-cell box for mutable, value global for
    // immutable); prefer those whenever the current fctx cannot resolve the
    // name itself. Guarded on localMap-absence so owner-fctx behavior is
    // unchanged (see the #1177 revert note in calls.ts for why a blanket
    // localMap-first lookup is NOT safe).
    const liveBoxLocalIdx = fctx.localMap.get(cap.name);
    const capUnresolvedHere = liveBoxLocalIdx === undefined;
    const liveBox = fctx.boxedCaptures?.get(cap.name);
    const liveBoxType = liveBoxLocalIdx === undefined ? undefined : getLocalType(fctx, liveBoxLocalIdx);
    const recordedSlotType = getLocalType(fctx, cap.outerLocalIdx);
    const recordedSlotHasLiveBoxType =
      liveBox !== undefined &&
      (recordedSlotType?.kind === "ref" || recordedSlotType?.kind === "ref_null") &&
      recordedSlotType.typeIdx === liveBox.refCellTypeIdx;
    // A source function expression can be emitted into more than one Wasm
    // frame (for example, once as a stored closure and again through a direct
    // call). Nested-function metadata is source-name keyed, so an immutable
    // capture can retain the first frame's slot while the second frame has
    // re-boxed the same binding at a different slot. Select the live cell only
    // when the capture's expected type, boxed-capture registry, and current
    // local all identify the same ref-cell type, and the recorded slot no
    // longer has that representation. This is intentionally narrower than
    // #1177's reverted blanket localMap-first lookup.
    const useLiveImmutableBox =
      !cap.mutable &&
      liveBoxLocalIdx !== undefined &&
      liveBox !== undefined &&
      cap.valType !== undefined &&
      (cap.valType.kind === "ref" || cap.valType.kind === "ref_null") &&
      cap.valType.typeIdx === liveBox.refCellTypeIdx &&
      (liveBoxType?.kind === "ref" || liveBoxType?.kind === "ref_null") &&
      liveBoxType.typeIdx === liveBox.refCellTypeIdx &&
      !recordedSlotHasLiveBoxType;
    // (#5303) The closure ABI wants the box's inner VALUE — asked directly
    // rather than through the old non-reference proxy, which mis-answered for a
    // read-only capture whose own value type is a GC reference and forwarded the
    // raw cell into the closure (`illegal cast` at moment's module init). See
    // `expectsBoxedCaptureValue`.
    const useLiveImmutableBoxValue =
      !cap.mutable &&
      liveBoxLocalIdx !== undefined &&
      liveBox !== undefined &&
      liveBoxType !== undefined &&
      (liveBoxType.kind === "ref" || liveBoxType.kind === "ref_null") &&
      liveBoxType.typeIdx === liveBox.refCellTypeIdx &&
      expectsBoxedCaptureValue(cap.valType, liveBox);
    if (cap.mutable && cap.valType) {
      const refCellTypeIdx = getOrRegisterRefCellType(ctx, cap.valType);
      const boxGlobal = capUnresolvedHere ? ctx.capturedBoxGlobals?.get(cap.name) : undefined;
      if (
        liveBoxLocalIdx !== undefined &&
        liveBox !== undefined &&
        (liveBoxType?.kind === "ref" || liveBoxType?.kind === "ref_null") &&
        liveBoxType.typeIdx === liveBox.refCellTypeIdx
      ) {
        fctx.body.push({ op: "local.get", index: liveBoxLocalIdx });
      } else if (boxGlobal !== undefined) {
        // Shared ref-cell box promoted to a module global — live
        // write-through semantics with the declaring function.
        fctx.body.push({ op: "global.get", index: boxGlobal.globalIdx });
        fctx.body.push({ op: "ref.as_non_null" });
      } else if (capUnresolvedHere && ctx.capturedGlobals.has(cap.name)) {
        // Value global (the capture is also directly referenced by the
        // accessor body) — box a copy. Best-effort: writes through the
        // closure do not propagate back, but the previous behavior was an
        // out-of-scope local read (emit crash / wrong local).
        fctx.body.push({ op: "global.get", index: ctx.capturedGlobals.get(cap.name)! });
        if (ctx.capturedGlobalsWidened.has(cap.name)) {
          fctx.body.push({ op: "ref.as_non_null" });
        }
        fctx.body.push({ op: "struct.new", typeIdx: refCellTypeIdx });
      } else {
        // `cap.outerLocalIdx` belongs to the frame that declared the nested
        // function.  When a lifted transitive caller materializes that
        // function as a VALUE, the same binding lives in one of the caller's
        // recorded capture slots instead.  This is the function-value twin of
        // the direct-call repair in call-identifier.ts: keep the deliberately
        // narrow resolver so owner-frame behaviour remains unchanged while an
        // explicitly recorded lifted capture cannot reuse a stale parent
        // index.  Deno's published `runImmediateCallbacks` closure reaches
        // this path while materializing `runImmediates` and forwarding its
        // mutable `queue` / `runNextTicks` dependencies.
        const capSourceIdx = captureSourceSlot(fctx, cap);
        fctx.body.push({ op: "local.get", index: capSourceIdx });
        fctx.body.push({ op: "struct.new", typeIdx: refCellTypeIdx });
        const boxedLocalIdx = allocLocal(fctx, `__boxed_${cap.name}`, {
          kind: "ref",
          typeIdx: refCellTypeIdx,
        });
        fctx.body.push({ op: "local.tee", index: boxedLocalIdx });
        fctx.localMap.set(cap.name, boxedLocalIdx);
        if (!fctx.boxedCaptures) fctx.boxedCaptures = new Map();
        fctx.boxedCaptures.set(cap.name, { refCellTypeIdx, valType: cap.valType });
      }
    } else if (useLiveImmutableBoxValue) {
      fctx.body.push({ op: "local.get", index: liveBoxLocalIdx! });
      fctx.body.push({ op: "struct.get", typeIdx: liveBox!.refCellTypeIdx, fieldIdx: 0 });
    } else if (useLiveImmutableBox) {
      fctx.body.push({ op: "local.get", index: liveBoxLocalIdx });
    } else if (capUnresolvedHere && ctx.capturedGlobals.has(cap.name)) {
      // (#2029 family A) Immutable capture promoted to a value global by
      // the accessor-capture pass — read it instead of the out-of-scope
      // declaring-function local slot.
      fctx.body.push(...promotedCaptureValueInstrs(ctx, cap.name, cap.valType, localGlobalIdx));
    } else {
      const capSourceIdx = captureSourceSlot(fctx, cap);
      const sourceType = getLocalType(fctx, capSourceIdx);
      // The enclosing frame may expose an immutable capture through the
      // canonical ref-cell created for a sibling/earlier nested function. The
      // closure ABI for this capture remains its raw value type, so store the
      // cell's value in the new closure rather than the cell object itself.
      // Without this unwrap a later `new CapturedConstructor()` receives a
      // Wasm struct and the host constructor bridge reports "not a
      // constructor".
      const sourceIsCanonicalBox =
        !cap.mutable &&
        liveBox !== undefined &&
        sourceType !== undefined &&
        (sourceType.kind === "ref" || sourceType.kind === "ref_null") &&
        sourceType.typeIdx === liveBox.refCellTypeIdx &&
        expectsBoxedCaptureValue(cap.valType, liveBox);
      fctx.body.push({ op: "local.get", index: capSourceIdx });
      if (sourceIsCanonicalBox) {
        fctx.body.push({ op: "struct.get", typeIdx: liveBox!.refCellTypeIdx, fieldIdx: 0 });
      }
    }
  }
  // #1205 Stage 3: after all value captures, push the boxed TDZ flag refs
  // (one per TDZ-flagged capture). Sourcing rules mirror calls.ts — see
  // the FNDECL-A4 cap-prepend block there for the full rationale. The
  // short version: only trust the LIVE `fctx.tdzFlagLocals[name]` lookup
  // when it points to an i32 in the current fctx. Otherwise (block-shadow
  // or cross-fctx transitive) push `i32.const 1` (treat as initialized) —
  // matches pre-#1205 behavior where the lifted body had no flag check.
  if (numTdzFlags > 0) {
    const i32RefCellTypeIdxForFlags = getOrRegisterRefCellType(ctx, { kind: "i32" });
    for (let ti = 0; ti < tdzFlaggedNested.length; ti++) {
      const cap = tdzFlaggedNested[ti]!;
      if (isSelfRef) {
        // (#1312) Self-reference inside the lifted body — the TDZ-flag
        // boxed refs arrive as params at index `numCaptures + ti` (after
        // all value captures). Re-push from there.
        fctx.body.push({ op: "local.get", index: numCaptures + ti });
        continue;
      }
      const existingBox = fctx.boxedTdzFlags?.get(cap.name);
      if (existingBox) {
        // (#4394) Null-guarded reuse — the teeing site may not dominate this one.
        pushBoxedTdzFlagRef(fctx, existingBox);
      } else {
        const liveFlagIdx = fctx.tdzFlagLocals?.get(cap.name);
        const liveType = liveFlagIdx !== undefined ? getLocalType(fctx, liveFlagIdx) : undefined;
        const liveOk = liveType?.kind === "i32";
        if (liveOk && liveFlagIdx !== undefined) {
          fctx.body.push({ op: "local.get", index: liveFlagIdx });
          fctx.body.push({ op: "struct.new", typeIdx: i32RefCellTypeIdxForFlags });
        } else {
          fctx.body.push({ op: "i32.const", value: 1 });
          fctx.body.push({ op: "struct.new", typeIdx: i32RefCellTypeIdxForFlags });
        }
        const flagBoxLocal = allocLocal(fctx, `__tdz_box_${cap.name}`, {
          kind: "ref",
          typeIdx: i32RefCellTypeIdxForFlags,
        });
        fctx.body.push({ op: "local.tee", index: flagBoxLocal });
        if (liveOk) {
          if (!fctx.boxedTdzFlags) fctx.boxedTdzFlags = new Map();
          fctx.boxedTdzFlags.set(cap.name, {
            refCellTypeIdx: i32RefCellTypeIdxForFlags,
            localIdx: flagBoxLocal,
            // (#4394) Raw i32 source for non-dominated reuse re-init.
            srcFlagIdx: liveFlagIdx,
          });
          if (!fctx.tdzFlagLocals) fctx.tdzFlagLocals = new Map();
          fctx.tdzFlagLocals.set(cap.name, flagBoxLocal);
        }
      }
    }
  }
  if (constructible) fctx.body.push({ op: "i32.const", value: 1 });
  if (metaInit) for (const instr of metaInit) fctx.body.push(instr);
  fctx.body.push({ op: "struct.new", typeIdx: structTypeIdx });
  fctx.body.push({ op: "local.set", index: memoLocal });
  // (#6987) Give a constructor its `__closure_proto_of` identity key.
  if (constructible && !isSelfRef) {
    fctx.body.push({ op: "local.get", index: memoLocal }, ...publishNestedFnValueInstrs(ctx, funcName));
  }

  const thenArm = fctx.body;
  popBody(fctx, savedBody);

  fctx.body.push({ op: "if", blockType: { kind: "empty" }, then: thenArm, else: [] });
  fctx.body.push({ op: "local.get", index: memoLocal });
  fctx.body.push({ op: "ref.as_non_null" });
}

/**
 * Emit a closure struct wrapping a plain function. Creates a per-function
 * trampoline that delegates to the original function.  Struct types are shared
 * across functions with the same signature so they can be reassigned.
 * Pushes the closure struct ref onto the stack and returns its type.
 */
export function emitFuncRefAsClosure(
  ctx: CodegenContext,
  fctx: FunctionContext,
  funcName: string,
  funcIdx: number,
  constructible = false,
): ValType | null {
  const sig = getFuncSignature(ctx, funcIdx);
  if (!sig) return null;

  // (#4437) The declaration behind `funcName`, for the `$fnmeta` slot. Resolved
  // ONCE here (both paths below need it) but materialized lazily — `fnMetaSlot`
  // mints an interned string global, and a path that ends up not carrying the
  // slot should not leave one behind.
  const metaDecl = sourceFunctionDeclarationForHandle(ctx, funcIdx);
  const explicitThisParam = hasExplicitThisParameter(metaDecl);
  // Constructibility belongs to the source function, not to whichever value
  // read happened to materialize its cached capture struct first. A self-read
  // can mint an ordinary function's artifact with `__constructible`, followed
  // by another lowering path that historically passed the default `false`.
  // Since artifacts are keyed by function identity, that disagreement omitted
  // one operand from the later `struct.new`. Normalize ordinary declarations
  // here so every materialization uses one stable layout.
  // (#4661) Lane-INDEPENDENT (was `noJsHost || native-first`) — see the note at
  // the function-EXPRESSION mint site in `closures.ts`.
  constructible =
    constructible ||
    (metaDecl !== undefined &&
      ts.isFunctionDeclaration(metaDecl) &&
      metaDecl.asteriskToken === undefined &&
      !(metaDecl.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false));
  // (#4440) A STATIC class method reaches this helper (not the cached-singleton
  // one — `property-access-dispatch.ts` reads `C.m` through `emitFuncRefAsClosure`),
  // and its `funcName` is the physical `ClassName_m`, which neither map above
  // holds. The member side table does; consulting it second keeps a real
  // function declaration's own metadata winning wherever both could answer.
  const metaSlotOf = (): ReturnType<typeof fnMetaSlot> =>
    fnMetaSlot(ctx, metaDecl) ?? fnMetaSlotForMemberName(ctx, funcName);

  const nestedCaptures = ctx.nestedFuncCaptures.get(funcName);
  if (nestedCaptures && nestedCaptures.length > 0) {
    // Functions with captures: create a closure struct that stores the capture values.
    // The trampoline extracts captures from the struct and passes them to the original function. (#857)
    //
    // (#2976) IDENTITY: the struct type + trampoline are minted ONCE per
    // funcName (module-level `nestedFnClosureArtifacts` dedupe below), and the
    // INSTANCE is memoized per enclosing activation in a `ref.is_null`-guarded
    // local (`fctx.nestedFnClosureMemos`). Previously every reference site
    // built a fresh struct type + trampoline + instance, so
    // `Constructor === Constructor` was false and a static/sidecar write
    // (`Constructor.resolve = fn`) landed on a dead instance the next
    // reference never saw (the #2671 Promise capability sub-bucket). The
    // lazy guard — rather than a prologue hoist — preserves the existing
    // value-capture semantics exactly: immutable captures copy their value at
    // the FIRST DYNAMIC reference, the same point the old per-site build
    // copied them; mutable captures were already live through ref cells.
    const numCaptures = nestedCaptures.length;
    // #1205 Stage 3: TDZ-flag captures get extra ref-cell fields after the
    // value captures, mirroring the leading-param layout of the lifted fn.
    const tdzFlaggedNested = nestedCaptures.filter((c) => c.hasTdzFlag);
    const numTdzFlags = tdzFlaggedNested.length;
    // The lifted fn's signature is [valueCaps..., tdzFlagBoxes..., userParams...].
    const sourceUserParams = sig.params.slice(numCaptures + numTdzFlags);
    // Captures stay leading raw ABI slots; only the declaration's TS-only
    // pseudo-this slot is removed from the first-class callable signature.
    const userParams = explicitThisParam ? sourceUserParams.slice(1) : sourceUserParams;
    const nativeGeneratorResultBridge = nativeGeneratorFunctionValueNeedsResultBridge(ctx, sig.results);
    const results = nativeGeneratorFunctionValueWrapperResults(ctx, sig.results);

    const wrapperTypes = getOrCreateFuncRefWrapperTypes(ctx, userParams, results);
    if (!wrapperTypes) return null;

    const cachedArtifacts = ctx.nestedFnClosureArtifacts?.get(funcName);
    if (cachedArtifacts) {
      const trampIdx = ctx.funcMap.get(cachedArtifacts.trampolineName);
      if (trampIdx !== undefined) {
        emitMemoizedNestedFnClosure(
          ctx,
          fctx,
          funcName,
          cachedArtifacts.structTypeIdx,
          trampIdx,
          nestedCaptures,
          tdzFlaggedNested,
          constructible,
          userParams.length,
          // Re-derived rather than cached alongside the struct type: the
          // metadata is a pure function of `metaDecl`, and the global it reads
          // is interned by key, so this yields the same instrs the mint site
          // emitted. A cached Instr[] would be ALIASED into two bodies, which
          // double-remaps on a late-import shift.
          metaSlotOf()?.init,
        );
        return initializeNativeGeneratorFunctionValue(ctx, fctx, metaDecl, {
          kind: "ref",
          typeIdx: cachedArtifacts.structTypeIdx,
        });
      }
    }

    // Create a custom struct with func + capture fields + TDZ-flag fields
    // (subtype of the base wrapper).
    const captureFields: FieldDef[] = nestedCaptures.map((_cap, i) => {
      const capParamType = sig.params[i]!;
      return { name: `cap${i}`, type: capParamType, mutable: false };
    });
    // #1205 Stage 3: append TDZ-flag ref-cell fields after the value captures
    // so the trampoline's struct.get of the flag uses the correct field index.
    let i32RefCellTypeIdxForFlags = -1;
    if (numTdzFlags > 0) {
      i32RefCellTypeIdxForFlags = getOrRegisterRefCellType(ctx, { kind: "i32" });
      for (const cap of tdzFlaggedNested) {
        captureFields.push({
          name: `__tdz_${cap.name}`,
          type: { kind: "ref" as const, typeIdx: i32RefCellTypeIdxForFlags },
          mutable: false,
        });
      }
    }
    if (constructible) {
      captureFields.push({ name: "__constructible", type: { kind: "i32" }, mutable: false });
    }
    // (#4437) This struct is ALREADY per-function, so the `$fnmeta` slot is
    // appended in place — no extra subtype. Last, after `__constructible`.
    const metaSlot = metaSlotOf();
    if (metaSlot) captureFields.push(metaSlot.field);
    const closureName = `__fn_cap_${funcName}_${ctx.closureCounter++}`;
    const structTypeIdx = ctx.mod.types.length;
    ctx.mod.types.push({
      kind: "struct",
      name: `${closureName}_struct`,
      fields: [
        { name: "func", type: { kind: "funcref" as const }, mutable: false },
        closureArityField(),
        closureBagField(),
        ...captureFields,
      ],
      superTypeIdx: wrapperTypes.structTypeIdx,
    });
    if (constructible) ctx.constructibleClosureTypeIdxs.add(structTypeIdx);
    if (metaSlot) {
      registerFnMetaFamily(ctx, structTypeIdx, CLOSURE_CAPTURE_FIELD_BASE + captureFields.length - 1);
    }

    // Use the base wrapper's func type so call_ref works via subtype cast
    const liftedFuncTypeIdx = wrapperTypes.liftedFuncTypeIdx;

    const trampolineName = `__fn_tramp_${funcName}_${ctx.closureCounter++}`;
    const trampolineBody: Instr[] = [];
    const trampolineLocals: { name: string; type: ValType }[] = [];

    // We always need the casted-self local when we have either >1 value captures
    // OR any TDZ-flag fields, because each requires a separate `struct.get`.
    const totalCapFields = numCaptures + numTdzFlags;
    if (totalCapFields > 1) {
      trampolineLocals.push({ name: "__casted_self", type: { kind: "ref", typeIdx: structTypeIdx } });
    }
    const castedSelfLocal = 1 + userParams.length;

    // Cast self from base struct to custom struct to access capture fields
    trampolineBody.push({ op: "local.get", index: 0 });
    trampolineBody.push({ op: "ref.cast", typeIdx: structTypeIdx });

    if (totalCapFields === 1) {
      // Exactly one capture field (a value capture; TDZ-flag-only with zero
      // value captures is impossible because each flag is paired with a value).
      trampolineBody.push({ op: "struct.get", typeIdx: structTypeIdx, fieldIdx: CLOSURE_CAPTURE_FIELD_BASE });
    } else {
      trampolineBody.push({ op: "local.set", index: castedSelfLocal });
      // Push value captures first, then TDZ-flag captures, mirroring the
      // lifted fn's leading-param order.
      for (let i = 0; i < totalCapFields; i++) {
        trampolineBody.push({ op: "local.get", index: castedSelfLocal });
        trampolineBody.push({ op: "struct.get", typeIdx: structTypeIdx, fieldIdx: i + CLOSURE_CAPTURE_FIELD_BASE });
      }
    }
    if (explicitThisParam) {
      // Dynamic call/apply dispatch publishes its receiver out-of-band, just
      // as it does for function-expression closures.
      trampolineBody.push({ op: "global.get", index: ensureCurrentThisGlobal(ctx) });
      trampolineBody.push(...coercionInstrs(ctx, { kind: "externref" }, sourceUserParams[0]!));
    }
    for (let i = 0; i < userParams.length; i++) {
      trampolineBody.push({ op: "local.get", index: i + 1 });
    }
    trampolineBody.push(trampolineForwardCall(funcIdx));
    if (nativeGeneratorResultBridge) trampolineBody.push({ op: "extern.convert_any" });

    const trampolineFuncIdx = mintDefinedFunc(ctx);
    ctx.trampolineForwarders.add(trampolineFuncIdx);
    pushDefinedFunc(ctx, trampolineFuncIdx, {
      name: trampolineName,
      typeIdx: liftedFuncTypeIdx,
      locals: trampolineLocals,
      body: trampolineBody,
      exported: false,
    });
    observeProgramAbiFunctionValue(ctx, funcIdx, trampolineFuncIdx);
    ctx.funcMap.set(trampolineName, trampolineFuncIdx);

    // Register closureInfo so array method callbacks can use call_ref.
    // (#4394) Carry `hasRestParam` from the source declaration: the generic
    // call-of-expression paths (call-tail-dispatch.ts) consult it to pack
    // trailing args into the rest vec — without it a dynamic call of a
    // rest-param nested fn coerced arg0 straight to the vec param (guarded
    // cast → null) and the callee trapped reading `rest.length`.
    const ownerDecl = sourceFunctionDeclarationForHandle(ctx, funcIdx);
    const ownerHasRest =
      ownerDecl !== undefined &&
      ts.isFunctionLike(ownerDecl) &&
      ownerDecl.parameters.some((p) => p.dotDotDotToken !== undefined);
    const closureInfo: ClosureInfo = {
      structTypeIdx,
      funcTypeIdx: wrapperTypes.closureInfo.funcTypeIdx,
      returnType: results.length > 0 ? results[0]! : null,
      paramTypes: userParams,
      minimumArgumentCount:
        ctx.closureMinimumArgumentCountByFuncTypeIdx.get(wrapperTypes.closureInfo.funcTypeIdx) ??
        wrapperTypes.closureInfo.minimumArgumentCount,
      ...(ownerHasRest ? { hasRestParam: true } : {}),
    };
    ctx.closureInfoByTypeIdx.set(structTypeIdx, closureInfo);
    noteFunctionValueInhabitant(ctx, structTypeIdx, ownerDecl); // (#6913) read via the shared base wrapper

    // (#2976) Register the module-level artifacts so every later reference —
    // in this or any other fctx — reuses this ONE struct type + trampoline
    // instead of minting fresh ones per site. Stored by trampoline NAME
    // (re-resolved via funcMap at emission) so late-import shifts can't
    // desync a cached raw index.
    (ctx.nestedFnClosureArtifacts ??= new Map()).set(funcName, { structTypeIdx, trampolineName });

    emitMemoizedNestedFnClosure(
      ctx,
      fctx,
      funcName,
      structTypeIdx,
      trampolineFuncIdx,
      nestedCaptures,
      tdzFlaggedNested,
      constructible,
      userParams.length,
      metaSlot?.init,
    );
    return initializeNativeGeneratorFunctionValue(ctx, fctx, metaDecl, { kind: "ref", typeIdx: structTypeIdx });
  }

  const userParams = explicitThisParam ? sig.params.slice(1) : sig.params;

  const nativeGeneratorResultBridge = nativeGeneratorFunctionValueNeedsResultBridge(ctx, sig.results);
  const wrapperResults = nativeGeneratorFunctionValueWrapperResults(ctx, sig.results);
  const wrapperTypes = constructible
    ? getOrCreateConstructibleFuncRefWrapperTypes(ctx, userParams, wrapperResults)
    : getOrCreateFuncRefWrapperTypes(ctx, userParams, wrapperResults);
  if (!wrapperTypes) return null;

  const { structTypeIdx, liftedFuncTypeIdx, closureInfo } = wrapperTypes;
  noteFunctionValueInhabitant(ctx, structTypeIdx, metaDecl); // (#6913)

  // Create a trampoline function for THIS specific function.
  // The trampoline takes (self, ...userParams) and calls the original function.
  const trampolineName = `__fn_tramp_${funcName}_${ctx.closureCounter++}`;
  const trampolineBody: Instr[] = [];

  if (explicitThisParam) {
    // Bridge the closure ABI back to the raw declaration ABI's pseudo-this
    // param without making it a positional user argument.
    trampolineBody.push({ op: "global.get", index: ensureCurrentThisGlobal(ctx) });
    trampolineBody.push(...coercionInstrs(ctx, { kind: "externref" }, sig.params[0]!));
  }
  // Push the user-visible params (skip self at param 0)
  for (let i = 0; i < userParams.length; i++) {
    trampolineBody.push({ op: "local.get", index: i + 1 });
  }
  trampolineBody.push(trampolineForwardCall(funcIdx));
  if (nativeGeneratorResultBridge) trampolineBody.push({ op: "extern.convert_any" });

  const trampolineFuncIdx = mintDefinedFunc(ctx);
  ctx.trampolineForwarders.add(trampolineFuncIdx);
  pushDefinedFunc(ctx, trampolineFuncIdx, {
    name: trampolineName,
    typeIdx: liftedFuncTypeIdx,
    locals: [],
    body: trampolineBody,
    exported: false,
  });
  ctx.funcMap.set(trampolineName, trampolineFuncIdx);

  // (#4437) `structTypeIdx` here is the SHARED per-signature wrapper, so the
  // metadata slot needs a per-base subtype. Falling back to the bare wrapper
  // when the subtype cannot be minted keeps this path's previous behaviour
  // (reflective `length` from `$arity`, no `name`) rather than failing.
  const metaSlot = metaSlotOf();
  const metaTypeIdx = metaSlot ? ensureFnMetaSubtype(ctx, structTypeIdx) : undefined;
  const allocTypeIdx = metaTypeIdx ?? structTypeIdx;

  // Emit: ref.func $trampoline, (#3673) $arity, (#4241) $bag, struct.new $closure_struct
  fctx.body.push({ op: "ref.func", funcIdx: trampolineFuncIdx });
  fctx.body.push({ op: "i32.const", value: userParams.length });
  fctx.body.push(closureBagInitInstr());
  if (constructible) fctx.body.push({ op: "i32.const", value: 1 });
  if (metaTypeIdx !== undefined && metaSlot) for (const instr of metaSlot.init) fctx.body.push(instr);
  fctx.body.push({ op: "struct.new", typeIdx: allocTypeIdx });

  return initializeNativeGeneratorFunctionValue(ctx, fctx, metaDecl, { kind: "ref", typeIdx: allocTypeIdx });
}

/**
 * (#1058) Where each binding was last published in a straight-line body: the
 * store instruction and its index. A re-emit is redundant while that store is
 * still in place earlier in the same body array, because it then runs before
 * any later instruction of the array. A rollback that truncates the body, or
 * an insert before the store, moves or replaces the recorded instruction, so
 * the check fails and the value is published again.
 */
const publishedBindings = new WeakMap<Instr[], Map<string, { index: number; instr: Instr }>>();

function publishedEarlierInBody(body: Instr[], name: string): boolean {
  const mark = publishedBindings.get(body)?.get(name);
  return mark !== undefined && body[mark.index] === mark.instr;
}

/**
 * Materialize the stable lexical value of a hoisted FunctionDeclaration at
 * its first dynamic value use. Returns true when the binding is already ready
 * or was filled by this call.
 */
export function materializeHoistedFunctionValueBinding(
  ctx: CodegenContext,
  fctx: FunctionContext,
  name: string,
  reemitForImmutableCapture = false,
): boolean {
  const alreadyMaterialized = fctx.materializedHoistedFunctionValueBindings?.has(name) === true;
  if (
    !fctx.hoistedFunctionValueBindings?.has(name) ||
    fctx.liftedCaptureNames?.has(name) ||
    (alreadyMaterialized && !reemitForImmutableCapture) ||
    fctx.materializingHoistedFunctionValueBindings?.has(name) ||
    (alreadyMaterialized && publishedEarlierInBody(fctx.body, name))
  ) {
    return alreadyMaterialized || fctx.materializingHoistedFunctionValueBindings?.has(name) || false;
  }

  // Compilation visits both conditional arms, while only one arm runs. A
  // sibling Function value emitted in the first arm therefore does not
  // dominate a closure constructed in the second arm. Immutable captures may
  // safely re-emit the materializer here: capture-carrying declarations reuse
  // their per-activation memo and capture-free declarations reuse their module
  // singleton, so this publishes the same Function object without changing
  // assignment semantics. Mutable captures keep the one-site behavior above.

  const localIdx = fctx.localMap.get(name);
  const funcIdx = ctx.funcMap.get(name);
  if (localIdx === undefined || funcIdx === undefined) return false;
  const boxed = fctx.boxedCaptures?.get(name);

  (fctx.materializingHoistedFunctionValueBindings ??= new Set()).add(name);

  // Capture-free declarations share the canonical lazy module singleton used
  // by ordinary identifier reads. Besides preserving JavaScript identity, the
  // singleton publishes the exact source-owned trampoline + cache pair to the
  // Program ABI. Capture-carrying declarations remain activation-local and
  // continue through the memoized per-frame closure path below.
  // Preserve the declaration's constructor capability on this eager binding
  // path too. Ordinary identifier reads make the same distinction; omitting
  // it here would make a hoisted `function f() {}` callable but report false
  // from IsConstructor once the stable lexical value had been materialized.
  // Prefer the handle-owned declaration so same-named cross-module functions
  // keep their own constructibility; retain the legacy maps as a compatibility
  // fallback for declarations registered before the structural index exists.
  const declaration =
    sourceFunctionDeclarationForHandle(ctx, funcIdx) ??
    ctx.funcMapOwnerDecl.get(name) ??
    ctx.topLevelFunctionDeclarations.get(name);
  // (#4661) Lane-INDEPENDENT (was `noJsHost || native-first`).
  const constructible =
    declaration !== undefined &&
    ts.isFunctionDeclaration(declaration) &&
    declaration.asteriskToken === undefined &&
    !(declaration.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false);
  const nestedCaptures = ctx.nestedFuncCaptures.get(name);
  const valueType =
    !nestedCaptures || nestedCaptures.length === 0
      ? emitCachedFuncClosureAccess(ctx, fctx, name, funcIdx, constructible)
      : emitFuncRefAsClosure(ctx, fctx, name, funcIdx, constructible);
  if (!valueType) {
    fctx.materializingHoistedFunctionValueBindings.delete(name);
    return false;
  }
  if (valueType.kind !== "externref" && valueType.kind !== "ref_extern") {
    fctx.body.push({ op: "extern.convert_any" });
  }
  if (boxed?.valType.kind === "externref") {
    const valueLocalIdx = allocLocal(fctx, `__fnvalue_${name}_${fctx.locals.length}`, { kind: "externref" });
    fctx.body.push({ op: "local.set", index: valueLocalIdx });
    fctx.body.push({ op: "local.get", index: localIdx });
    fctx.body.push({ op: "local.get", index: valueLocalIdx });
    fctx.body.push({ op: "struct.set", typeIdx: boxed.refCellTypeIdx, fieldIdx: 0 });
  } else {
    fctx.body.push({ op: "local.set", index: localIdx });
  }
  fctx.materializingHoistedFunctionValueBindings.delete(name);
  (fctx.materializedHoistedFunctionValueBindings ??= new Set()).add(name);
  let published = publishedBindings.get(fctx.body);
  if (!published) publishedBindings.set(fctx.body, (published = new Map()));
  published.set(name, { index: fctx.body.length - 1, instr: fctx.body[fctx.body.length - 1]! });
  return true;
}

/**
 * A `FunctionContext` shaped exactly like a func-decl trampoline's WRAPPER
 * signature (`__self` at slot 0, the wrapper's user params at 1..N), so helpers
 * that allocate scratch locals compute indices past the real params and the
 * allocated `localDefs` can be attached to the registered function.
 *
 * `finalizeMethodTrampolines` builds this inline for its coercion temps; the
 * (#4630) async-promise wrap needs the identical thing at REGISTRATION time,
 * where no `FunctionContext` exists yet. Callers assign `body` themselves.
 */
export function miniTrampolineFctx(
  name: string,
  wrapperUserParams: readonly ValType[],
  wrapperResult: ValType | undefined,
  localDefs: LocalDef[],
): FunctionContext {
  return {
    name,
    params: [
      { name: "__self", type: { kind: "anyref" } },
      ...wrapperUserParams.map((p, i) => ({ name: `__p${i}`, type: p })),
    ],
    locals: localDefs,
    localMap: new Map(),
    returnType: wrapperResult ?? null,
    body: [],
    blockDepth: 0,
    breakStack: [],
    continueStack: [],
    labelMap: new Map(),
    savedBodies: [],
  };
}

/** (#4437) Narrow a singleton's optional metadata pair into the emit argument. */
export function fnMetaAllocOf(
  singleton: FuncClosureSingleton,
): { allocStructTypeIdx: number; metaInit: Instr[] } | undefined {
  return singleton.allocStructTypeIdx !== undefined && singleton.metaInit !== undefined
    ? { allocStructTypeIdx: singleton.allocStructTypeIdx, metaInit: singleton.metaInit }
    : undefined;
}

export function emitLazyClosureCacheAccess(
  fctx: FunctionContext,
  cacheGlobalIdx: number,
  trampolineFuncIdx: number,
  structTypeIdx: number,
  arity: number,
  constructible = false,
  /** (#4437) `$fnmeta` operand + the SUBTYPE to allocate, when the slot exists. */
  meta?: { allocStructTypeIdx: number; metaInit: Instr[] },
): void {
  const initBody: Instr[] = [
    { op: "ref.func", funcIdx: trampolineFuncIdx },
    { op: "i32.const", value: arity }, // (#3673) $arity
    closureBagInitInstr(), // (#4241) $bag
    ...(constructible ? ([{ op: "i32.const", value: 1 }] satisfies Instr[]) : []),
    ...(meta ? meta.metaInit : []),
    { op: "struct.new", typeIdx: meta ? meta.allocStructTypeIdx : structTypeIdx },
    { op: "extern.convert_any" },
    { op: "global.set", index: cacheGlobalIdx },
  ];
  fctx.body.push({ op: "global.get", index: cacheGlobalIdx });
  fctx.body.push({ op: "ref.is_null" });
  fctx.body.push({
    op: "if",
    blockType: { kind: "empty" },
    then: initBody,
    else: [],
  });
  fctx.body.push({ op: "global.get", index: cacheGlobalIdx });
}

/**
 * (#7106) Prepare an IR-callable accessor for the SAME canonical lazy cache.
 * It emits the existing allocation kernel, including constructible/rest/fnmeta
 * operands. A generic closure.new cannot represent those target-owned fields.
 * No declaration is added by an IR body emitter.
 */
export function ensureFuncClosureSingletonAccessor(
  ctx: CodegenContext,
  funcName: string,
  funcIdx: number,
): { readonly singleton: FuncClosureSingleton; readonly accessorFuncIdx: number } | null {
  const singleton = ensureFuncClosureSingleton(ctx, funcName, funcIdx);
  if (!singleton) return null;
  const key = ctx.funcClosureSingletonKeyByFuncIdx.get(funcIdx);
  if (key === undefined) return null;
  const name = `__fn_value_${key}`;
  const existing = ctx.funcMap.get(name);
  const locals: LocalDef[] = [];
  const fctx = miniTrampolineFctx(name, [], { kind: "externref" }, locals);
  emitLazyClosureCacheAccess(
    fctx,
    singleton.cacheGlobalIdx,
    singleton.trampolineFuncIdx,
    singleton.closureStructTypeIdx,
    ctx.closureInfoByTypeIdx.get(singleton.closureStructTypeIdx)?.paramTypes.length ?? 0,
    singleton.constructible,
    fnMetaAllocOf(singleton),
  );
  if (existing !== undefined) {
    const fn = definedFuncAt(ctx, existing);
    const signature = fn ? ctx.mod.types[fn.typeIdx] : undefined;
    // Compare the complete generated kernel and ABI, not a synthetic prefix.
    // These are compiler-owned instruction data, never source AST objects.
    if (
      ctx.funcMapOwnerDecl.has(name) ||
      fn?.name !== name ||
      signature?.kind !== "func" ||
      signature.params.length !== 0 ||
      signature.results.length !== 1 ||
      signature.results[0]?.kind !== "externref" ||
      fn.locals.length !== locals.length ||
      JSON.stringify(fn.body) !== JSON.stringify(fctx.body)
    )
      return null;
    return { singleton, accessorFuncIdx: existing };
  }
  const typeIdx = addFuncType(ctx, [], [{ kind: "externref" }], "$fn_value_accessor");
  const accessorFuncIdx = mintDefinedFunc(ctx);
  pushDefinedFunc(ctx, accessorFuncIdx, { name, typeIdx, locals, body: fctx.body, exported: false });
  ctx.funcMap.set(name, accessorFuncIdx);
  return { singleton, accessorFuncIdx };
}
