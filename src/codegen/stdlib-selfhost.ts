// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3141 — self-hosted stdlib driver (pilot: Math helpers).
 *
 * Compiles a builtin written as ORDINARY TypeScript source (see
 * `src/stdlib/math/`) through the compiler's OWN pipeline —
 * `lowerFunctionAstToIr` (front-end) → IR hygiene passes →
 * `lowerIrFunctionToWasm` (BackendEmitter) — and registers the result as
 * a defined function, exactly where the hand-emitted `Instr[]` bodies
 * used to be pushed. This is the porffor model: builtins are source the
 * compiler precompiles, not hand-assembly.
 *
 * Two-stage split (why it's cheap):
 *   1. `buildSelfHostedIr` (`../ir/self-hosted-ir.ts`, the context-free half,
 *      #8176) — parse + from-ast + verify + passes. The
 *      resulting `IrFunction` is CONTEXT-INDEPENDENT (all cross-function
 *      references are symbolic `IrFuncRef`s by name — spec #1131 §1.2),
 *      so it is memoized once per process and shared across compilations.
 *      The IR is never mutated after the pass pipeline (lowering only
 *      reads it), which is what makes the memoization sound.
 *   2. `emitSelfHostedMathFunc` — per compilation, lower the memoized IR
 *      against the LIVE CodegenContext. Symbol resolution happens here:
 *      `IrFuncRef("Math_exp")` → `ctx.funcMap` (the sibling helper
 *      registered moments earlier by `emitInlineMathFunctions`), and the
 *      function's own type is interned through the shared `addFuncType`
 *      registry. The produced body is plain `Instr[]` with absolute call
 *      indices — the same shape the hand-written bodies had, so every
 *      downstream pass (late-import index fixups, DCE, binary emit)
 *      treats it identically.
 *
 * Scope guard: the pilot's builtins are pure-f64 leaf math. Their IR
 * must never reference globals, objects, closures, or vecs — the resolver
 * below throws on all of those, which turns any accidental dialect growth
 * in `src/stdlib/math/` into a loud compile error instead of a miscompile.
 * (#3256 widened the STRING arms — resolveString + the emitString* hooks +
 * makeResolver's name-fallback in resolveFunc — for the Tier-1 string
 * family; they are native-strings-mode-only and fail loudly elsewhere.)
 *
 * #3161 — generalized typed path (`SelfHostedFuncDef` / `emitSelfHostedFunc`):
 * the scale-up families (array-methods #3159, object-runtime #3160) need
 * builtins whose params/returns/callees are NOT unary f64: externref
 * params, void kernels, i32 results, and ctx-bound `ref_null { typeIdx }`
 * raw-array params. The generalized path carries explicit positional
 * param types + a typed callee map, flowing through from-ast's existing
 * `paramTypeOverrides` / `returnTypeOverride`. It is deliberately NOT
 * process-memoized: a `typeIdx` inside a def's types is only meaningful
 * in the CodegenContext that registered it, so the IR must be rebuilt
 * per emission. That costs little — `emitSelfHostedFunc` early-returns
 * via `ctx.funcMap` (once per compilation, the same lifecycle the hand
 * `Instr[]` bodies had). The global/named-type scope guard stays: raw
 * ValType refs (`ref_null`) are `val`-kind and never hit `resolveType`,
 * while any accidental use of module globals or symbolic named types in
 * stdlib source remains a loud compile error.
 *
 * Caller-side dialect rule: from-ast validates direct-call args by EXACT
 * IrType equality (`irTypeArgAssignable`) — declare numeric index params
 * as `f64` in callee sigs (kernels trunc internally); there is no
 * implicit f64→i32 argument coercion. Params whose type isn't spellable
 * as a TS primitive should be annotated `unknown` in the source (a
 * non-primitive annotation defers to the positional override). Void
 * builtins must end with an explicit `return;` — a loop is not a valid
 * tail statement in the IR subset (`lowerTail`).
 */

import type { IrFromAstResolver } from "../ir/from-ast.js";
import type { LoweredInstr } from "../wasm/model/neutral-instructions.js";
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";
import { buildInlineNativeStringLiteral } from "../runtime/wasmgc/values/string-literal-bodies.js";
import type { SelfHostedFuncDef } from "../frontend/builtins/contracts.js";
import type { IrFunction } from "../ir/nodes.js";
import { IR_VEC_ELEM_SET_PREFIX, parseIrVectorRuntimeElement } from "../ir/vector-runtime.js";
import { isIntrinsicId } from "../ir/intrinsics.js";
import type { Instr, ValType } from "../ir/types.js";
import { ensureNativeCharCodeAtHelper, NATIVE_CHARCODEAT_FN } from "./char-code-at-helpers.js";
import { ensureVecElemSet, ensureVecElemSetForElement } from "./vec-elem-set.js";
import { VEC_ELEM_SET_PREFIX } from "../shared/contracts/vector-store-helper.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "../ir/lower.js";
import { mathLibraryDef, NATIVE_STRINGS_FROMAST_RESOLVER, providerAttachedIr } from "../ir/self-hosted-ir.js";
import type { MathSourceFunction } from "../stdlib/math/index.js";
import type { CodegenContext } from "./context/types.js";
import { addFuncType } from "./registry/types.js";
import { mintDefinedFunc, nativeStrHelperHandle, pushDefinedFunc } from "./func-space.js";
import { ensureExnTag } from "./registry/imports.js";

/**
 * (#3256) Build-time from-ast resolver for `dialect: "native-strings"` defs,
 * bound to the live ctx: the plan table + `resolveString()` (needed by
 * from-ast's string-SLOT binding for mutated string `let`s — it bakes the
 * slot's `(ref $AnyString)` Wasm-local type into the IR, which is exactly why
 * dialect defs carry no `memoKey`).
 */
function makeNativeStringsBuildResolver(ctx: CodegenContext): IrFromAstResolver {
  return {
    ...NATIVE_STRINGS_FROMAST_RESOLVER,
    resolveString(): ValType {
      if (ctx.anyStrTypeIdx >= 0) {
        return { kind: "ref", typeIdx: ctx.anyStrTypeIdx };
      }
      return { kind: "externref" };
    },
  };
}

/**
 * #3161 — lower a typed self-hosted builtin against the live context and
 * register it as a defined function under `def.name`. Same registration
 * discipline as the math path (stable-regime mint + push, funcMap entry,
 * `exported: false`) so call sites cannot tell the difference from the
 * hand-emitted `Instr[]` body it replaces.
 *
 * Idempotent: early-returns the existing funcIdx when `def.name` is
 * already registered (mirrors the `ensure*` convention of the hand
 * emitters this replaces).
 *
 * Precondition: every callee in `def.calleeTypes` that the source
 * actually calls is already registered in `ctx.funcMap` (families
 * convert leaf-first; retained hand kernels are emitted before the
 * self-hosted bodies that call them).
 */
export function emitSelfHostedFunc(ctx: CodegenContext, def: SelfHostedFuncDef): number {
  const existing = ctx.funcMap.get(def.name);
  if (existing !== undefined) return existing;

  // (#3256) native-strings defs build against the live ctx (string-slot
  // ValTypes need resolveString()); everything else stays resolver-less.
  const fromAst = def.dialect === "native-strings" ? makeNativeStringsBuildResolver(ctx) : undefined;
  return lowerAndRegister(ctx, def.name, providerAttachedIr(def, ctx.wasi ? "wasi" : "standalone", fromAst));
}

/**
 * (#3256 Tier-1) Resolve a native-string runtime helper's funcIdx.
 *
 * (#3909) Ordering matters, and it is the opposite of what the original
 * comment assumed. `ctx.nativeStrHelpers` entries are minted by
 * `mintDefinedFunc`, so since #1916 S3 they are **STABLE-regime handles**
 * (`>= STABLE_FUNC_BASE`): layout-independent ids that no shifter touches and
 * that `resolveLayout` maps to a concrete index once, at emit. A stable handle
 * is therefore the *authoritative* identity and can never go stale.
 *
 * The `ctx.numImportFuncs + i` name scan below yields a **LIVE-regime**
 * absolute index instead — a number that is only correct until the next import
 * lands, after which it depends on every shifter (`shiftLateImportIndices`,
 * `reconcileNativeStrFinalizeShift`, dead-elim's renumber) covering it. Running
 * that scan *first* silently downgraded an already-correct stable handle to a
 * fragile live index.
 *
 * That downgrade is #3909: in a module with enough import churn (JSON.stringify
 * + a regex + one more string feature is the minimal trigger — the regex adds
 * `RegExp_new`/`string_match`, JSON adds `JSON_stringify` and the
 * `__str_from_mem`/`__str_to_mem`/`__str_extern_len` bridge), the baked live
 * index for `__str_substring` ended up exactly one below the real slot. The
 * self-hosted `__str_trimStart` body then called `__str_compare` — arity 2, not
 * 3 — and the module failed validation with
 * "call[0] expected type (ref null 6), found i32.trunc_sat_f64_s of type i32".
 * Single-feature modules never reached the desync, which is why it looked like
 * a three-feature interaction.
 *
 * So: funcMap first (unchanged), then any STABLE handle, and only then the
 * live-regime name scan — which remains as the fallback for helpers registered
 * before stable minting (a live entry in `nativeStrHelpers` really can be
 * stale, which is the case the scan was written for). That ordering lives in
 * the shared `nativeStrHelperHandle` (src/codegen/func-space.ts), which every
 * helper-by-name resolver now goes through.
 */
function resolveNativeStrHelper(ctx: CodegenContext, helperName: string): number | null {
  const idx = ctx.funcMap.get(helperName);
  if (idx !== undefined) return idx;
  return nativeStrHelperHandle(ctx, helperName) ?? null;
}

/** Shared lowering + registration glue for both driver paths. */
function lowerAndRegister(ctx: CodegenContext, name: string, ir: IrFunction): number {
  // (#3256) String-backend guard: the Tier-1 string hooks below serve the
  // native-strings families ONLY (they are emitted from inside
  // `ensureNativeStringHelpers`, which exists only in native mode). A string
  // op reaching lowering in host-strings mode means a def was emitted from
  // the wrong place — fail loudly rather than miscompile.
  const requireNativeStrings = (what: string): void => {
    if (ctx.anyStrTypeIdx < 0) {
      throw new Error(
        `stdlib-selfhost: ${name} needs ${what} but the compilation is not in native-strings mode — ` +
          `string-family builtins must be emitted from ensureNativeStringHelpers`,
      );
    }
  };
  const resolver: IrLowerResolver = {
    resolveFunc(ref) {
      if (ref.binding.kind === "unit") {
        throw new Error(
          `stdlib-selfhost: ${name} cannot resolve source unit ${ref.binding.unitId} / ${ref.name} through the runtime provider`,
        );
      }
      // (#3257 Tier-2) `__vec_elem_set_<vecTypeIdx>` — element-store helper
      // with full legacy grow semantics, materialized on demand (mirrors
      // integration.ts's arm: append-only defined function, never an import,
      // idempotent via funcMap). NOTE for stdlib authors: the helper's real
      // ABI takes an i32 index — a TS-source caller must declare that exact
      // sig in calleeTypes and produce an i32 arg (e.g. a comparison result);
      // f64 index arithmetic needs an `__arri_*`-style f64-ABI wrapper.
      if (ref.binding.kind === "intrinsic" && ref.binding.symbol.startsWith(IR_VEC_ELEM_SET_PREFIX)) {
        const element = parseIrVectorRuntimeElement(ref.binding.symbol, IR_VEC_ELEM_SET_PREFIX);
        const helperIdx = element ? ensureVecElemSetForElement(ctx, element) : null;
        if (helperIdx === null) {
          throw new Error(`stdlib-selfhost: ${name} cannot materialize ${ref.name} (unsupported logical vec)`);
        }
        return helperIdx;
      }
      if (ref.binding.kind === "intrinsic" && ref.binding.symbol.startsWith(VEC_ELEM_SET_PREFIX)) {
        const vecTypeIdx = Number(ref.binding.symbol.slice(VEC_ELEM_SET_PREFIX.length));
        const helperIdx = Number.isInteger(vecTypeIdx) ? ensureVecElemSet(ctx, vecTypeIdx) : null;
        if (helperIdx === null) {
          throw new Error(`stdlib-selfhost: ${name} cannot materialize ${ref.name} (not a recognisable vec struct)`);
        }
        return helperIdx;
      }
      // (#3256) Guarded native charCodeAt — materialized on demand, same
      // append-only defined-function discipline as integration.ts's arm
      // (never an import, no existing funcIdx shifts; idempotent via funcMap).
      if (ref.binding.kind === "intrinsic" && ref.binding.symbol === NATIVE_CHARCODEAT_FN) {
        const helperIdx = ensureNativeCharCodeAtHelper(ctx);
        if (helperIdx === null) {
          throw new Error(
            `stdlib-selfhost: ${name} cannot materialize ${ref.name} (native-string helpers unavailable)`,
          );
        }
        return helperIdx;
      }
      if (ref.binding.kind === "intrinsic" && isIntrinsicId(ref.binding.symbol)) {
        const providerIdx = ctx.funcMap.get(ref.name);
        if (providerIdx !== undefined) return providerIdx;
        throw new Error(`stdlib-selfhost: ${name} cannot resolve prepared intrinsic provider ${ref.name}`);
      }
      const adapterName =
        ref.binding.kind === "runtime" || ref.binding.kind === "intrinsic"
          ? ref.binding.symbol
          : ref.binding.kind === "import"
            ? ref.binding.field
            : ref.name;
      const idx = ctx.funcMap.get(adapterName);
      if (idx !== undefined) return idx;
      // (#3256 Tier-1) makeResolver's name-fallback: native-string kernels
      // (`__str_flatten`, `__str_substring`, …) live in `ctx.nativeStrHelpers`,
      // not `ctx.funcMap`; re-resolve by name against the post-shift function
      // table first, helpers map last (see resolveNativeStrHelper).
      const helperIdx = resolveNativeStrHelper(ctx, adapterName);
      if (helperIdx !== null) return helperIdx;
      throw new Error(
        `stdlib-selfhost: ${name} calls "${ref.name}" but it is not registered yet — ` +
          `emit callees leaf-first (check the family's phase ordering)`,
      );
    },
    resolveGlobal(ref) {
      throw new Error(`stdlib-selfhost: ${name} must not reference globals (got "${ref.name}")`);
    },
    resolveType(ref) {
      // No current stdlib source emits an explicit symbolic type ref. The
      // string struct flows through resolveString as a ValType; future type
      // producers must attach a ProgramAbiSession locator before widening.
      throw new Error(
        `stdlib-selfhost: ${name} cannot resolve symbolic type binding ${ref.binding.bindingId} (${ref.name})`,
      );
    },
    internFuncType(type) {
      return addFuncType(ctx, type.params, type.results, type.name);
    },
    // -----------------------------------------------------------------
    // (#3256 Tier-1) String backend — native-strings mode only. Mirrors
    // the corresponding makeResolver arms (src/legacy/ir-bridge/integration.ts), resolving
    // helper indices by post-shift name scan at emission time; later import
    // shifts are repaired uniformly by reconcileNativeStrFinalizeShift,
    // exactly as for the hand-emitted sibling bodies.
    // -----------------------------------------------------------------
    nativeStrings(): boolean {
      return ctx.nativeStrings;
    },
    ensureExnTag(): number {
      return ensureExnTag(ctx);
    },
    resolveString(): ValType {
      if (ctx.anyStrTypeIdx >= 0) {
        return { kind: "ref", typeIdx: ctx.anyStrTypeIdx };
      }
      return { kind: "externref" };
    },
    emitStringConst(value: string): readonly LoweredInstr[] {
      requireNativeStrings("string.const");
      // Inline WTF-16 literal — same shape as makeResolver's native arm /
      // legacy compileNativeStringLiteral (i16 path; stdlib sources carry no
      // utf8-storage alloc annotations).
      return buildInlineNativeStringLiteral(ctx, value);
    },
    emitStringConcat(): readonly Instr[] {
      requireNativeStrings("string.concat");
      const idx = resolveNativeStrHelper(ctx, "__str_concat");
      if (idx === null) throw new Error(`stdlib-selfhost: ${name} needs __str_concat but it is not registered`);
      return [{ op: "call", funcIdx: idx }];
    },
    emitStringEquals(): readonly Instr[] {
      requireNativeStrings("string.eq");
      const idx = resolveNativeStrHelper(ctx, "__str_equals");
      if (idx === null) throw new Error(`stdlib-selfhost: ${name} needs __str_equals but it is not registered`);
      return [{ op: "call", funcIdx: idx }];
    },
    emitStringLen(): readonly Instr[] {
      requireNativeStrings("string.len");
      // AnyString.length is field 0 (cons strings carry the total length,
      // so no flatten is needed — matches makeResolver's native arm).
      return [{ op: "struct.get", typeIdx: ctx.anyStrTypeIdx, fieldIdx: 0 }];
    },
  };

  const { func } = lowerIrFunctionToWasm(ir, resolver);
  const funcIdx = mintDefinedFunc(ctx);
  pushDefinedFunc(ctx, funcIdx, {
    name,
    typeIdx: func.typeIdx,
    locals: func.locals,
    body: func.body,
    exported: false,
  });
  ctx.funcMap.set(name, funcIdx);
  return funcIdx;
}

/**
 * Lower a Math library source function against the live context and register
 * it under its name. Its callees must already be registered, which emitting
 * in library order guarantees.
 */
export function emitSelfHostedMathFunc(ctx: CodegenContext, fn: MathSourceFunction): number {
  return emitSelfHostedFunc(ctx, mathLibraryDef(fn));
}
