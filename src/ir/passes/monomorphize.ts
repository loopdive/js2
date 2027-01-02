// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Middle-end IR monomorphization — spec #1167c Pass 1.
//
// Clones polymorphic callees that are called with distinct argument type
// tuples across call sites, then redirects each call site to its
// type-specialised clone. This turns a single externref-boxing-through
// function into N narrow functions whose bodies can lower straight to
// ValType-typed Wasm code — avoiding the round-trip through `__box_number`
// / `__unbox_number` that the legacy path incurs on every boxed call.
//
// Why not re-run `buildTypeMap` afterwards
// ========================================
//
// `propagate.ts:buildTypeMap` walks the TypeScript AST. A clone such as
// `identity$string` has no `ts.FunctionDeclaration` — it exists only in
// the IR. So we cannot re-seed clone signatures by re-running buildTypeMap.
// Instead this pass RETURNS the clone signatures it produced; the pipeline
// integrates them into the `calleeTypes` override map (used by the
// AST→IR lowerer and subsequent passes) BEFORE downstream passes run.
//
// V1 scope — what we clone
// ========================
//
// A callee is monomorphizable iff ALL of:
//
//   - non-recursive (not part of any SCC, including self-loops)
//   - single-block body
//   - body instructions do NOT consume any parameter as an operand.
//     Rationale: if a callee's `f64.add(param, const)` is retyped from
//     `param: f64` to `param: externref`, the instruction's operand type
//     no longer matches the operator — producing invalid Wasm. V1 rejects
//     such callees; later phases will re-infer instruction resultTypes
//     under the retyped params.
//   - body size ≤ MAX_CALLEE_SIZE
//   - there exist ≥ 2 distinct argument-type tuples across its call sites
//   - distinct tuple count ≤ MAX_VARIANTS_PER_CALLEE
//
// The operand-free-of-params guard is narrow BUT covers the common
// "identity-like" polymorphic helpers (return-param, return-const) that
// pure-numeric code paths boxed-and-unboxed through on the legacy path.
//
// Growth guard (pass-end)
// =======================
//
// Before applying any clone, we compute the total new instructions across
// every planned clone. If `originalSize + newInstrs > 1.5 * originalSize`,
// we abandon the entire monomorphization. The guard fires pass-end, not
// per-callee, so the compositional blow-up across A→B→C each with 4
// variants (up to 64 clones of C) is detected globally.
//
// The "abandon the entire pass" fallback is coarse — a more sophisticated
// policy would drop the worst-ROI plans first. For V1 the coarse choice
// matches the spec's conservative posture: when in doubt, keep the module
// small.

import {
  type IrFuncRef,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrModule,
  type IrParam,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { directCallGraph } from "../analysis/known-callers.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { ValType } from "../types.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { IrDerivedUnitProvenance, IrUnitId } from "../identity.js";
import { irUnitFuncRef } from "../callable-bindings.js";
import { recastInstruction } from "../packed/edits.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { copiedBlocks } from "./copy-function.js";
import { irFnctorShapeKey } from "../type-key.js";
import { listUnder } from "../../shared/contracts/list-under.js";

/** Maximum number of distinct type tuples we'll clone a single callee for. */
const MAX_VARIANTS_PER_CALLEE = 4;
/** Callees bigger than this are never cloned. */
const MAX_CALLEE_SIZE = 20;
/** New instructions budget relative to the module's pre-pass instruction count. */
const GROWTH_BUDGET = 0.5;

/**
 * Signature of an IR-only clone. The caller integrates this into its
 * `calleeTypes` override map so downstream passes see the narrowed types.
 */
export interface MonomorphizeCloneSignature {
  /** Compatibility/debug label for the structurally keyed clone. */
  readonly name: string;
  readonly params: readonly IrType[];
  readonly returnType: IrType;
}

export interface MonomorphizeResult {
  readonly module: IrModule;
  /** Map from clone identity → signature. Empty when the pass made no changes. */
  readonly cloneSignatures: ReadonlyMap<IrUnitId, MonomorphizeCloneSignature>;
  /** Explicit clone identity → source callee identity for source-owner rollup. */
  readonly cloneOrigins: ReadonlyMap<IrUnitId, IrUnitId>;
  /** Exact pass-allocation provenance for each clone, keyed by clone identity. */
  readonly cloneUnitProvenance: ReadonlyMap<IrUnitId, IrDerivedUnitProvenance>;
}

interface CallSite {
  readonly callerUnitId: IrUnitId;
  readonly call: IrInstrCall;
}

interface TupleGroup {
  readonly argTypes: readonly IrType[];
  readonly calls: CallSite[];
}

// Steps 1 and 2. A nested call can close a cycle, but only roots can be
// rewritten. Look up argument types only for callees that could be cloned.
function groupCalls(functions: readonly IrFunction[]) {
  const sites = new Map<IrFunction, CallSite[]>();
  const { byUnitId, recursiveSet } = directCallGraph(
    functions,
    (id) => `ir/monomorphize: duplicate function unitId ${id}`,
    (caller, call, callee, { instrIdx }) => {
      if (instrIdx === undefined) return;
      listUnder(sites, callee, { callerUnitId: caller.unitId, call });
    },
  );
  const types = new Map<IrUnitId, ReturnType<typeof irValueTypes>>();
  const grouped = new Map<IrUnitId, Map<string, TupleGroup>>();
  for (const [callee, calls] of sites) {
    if (calls.length < 2 || recursiveSet.has(callee.unitId) || !isMonomorphizable(callee)) continue;
    const groups = new Map<string, TupleGroup>();
    for (const site of calls) {
      const id = site.callerUnitId;
      let values = types.get(id);
      if (!values) {
        values = irValueTypes(byUnitId.get(id)!);
        types.set(id, values);
      }
      const argTypes: IrType[] = [];
      for (const arg of site.call.args) {
        const type = values.get(arg);
        if (!type) break;
        argTypes.push(type);
      }
      if (argTypes.length !== site.call.args.length) continue;
      const key = tupleKey(argTypes);
      const group = groups.get(key) ?? { argTypes, calls: [] };
      group.calls.push(site);
      groups.set(key, group);
    }
    grouped.set(callee.unitId, groups);
  }
  return { byUnitId, grouped };
}

/**
 * Monomorphize polymorphic callees across an IR module. Returns the input
 * module unchanged (and an empty signature map) when no profitable clones
 * exist or the growth budget would be exceeded.
 */
export function monomorphize(mod: IrModule, registry?: AllocSiteRegistry): MonomorphizeResult {
  const { byUnitId, grouped } = groupCalls(mod.functions);

  // -------------------------------------------------------------------------
  // Step 3 — plan clones.
  //
  // For each callee with > 1 distinct tuple and ≤ MAX_VARIANTS_PER_CALLEE:
  //   - Tuple 0 keeps targeting the original callee (no clone needed)
  //   - Tuples 1..N-1 each get a dedicated clone
  //
  // We only keep a plan if cloning preserves the callee's declared param
  // shape (same arity, same kind-count). A tuple whose arg count mismatches
  // the callee's param count is a bug upstream — skip the callee entirely.
  // -------------------------------------------------------------------------
  interface ClonePlan {
    readonly provenance: IrDerivedUnitProvenance;
    readonly cloneName: string;
    readonly argTypes: readonly IrType[];
    readonly calls: readonly CallSite[];
  }
  const planByCallee = new Map<IrUnitId, ClonePlan[]>();
  const usedNames = new Set<string>(mod.functions.map((fn) => fn.name));
  for (const [calleeUnitId, byKey] of grouped) {
    if (byKey.size < 2) continue;
    if (byKey.size > MAX_VARIANTS_PER_CALLEE) continue;
    const callee = byUnitId.get(calleeUnitId)!;
    const plans: ClonePlan[] = [];
    // Deterministic ordering: sort by tuple key so clone names are stable.
    const entries = [...byKey.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    let skip = false;
    for (const [, group] of entries) {
      if (group.argTypes.length !== callee.params.length) {
        skip = true;
        break;
      }
    }
    if (skip) continue;
    // First tuple keeps the original callee. The rest get clones.
    for (let i = 1; i < entries.length; i++) {
      const [, group] = entries[i]!;
      const baseName = `${callee.name}$${nameSuffixFor(group.argTypes)}`;
      const cloneName = uniquifyName(baseName, usedNames);
      const ordinal = i - 1;
      const provenance: IrDerivedUnitProvenance = Object.freeze({
        id: createDerivedIrUnitId({
          parentId: callee.unitId,
          role: "monomorphization-clone",
          ordinal,
        }),
        parentId: callee.unitId,
        role: "monomorphization-clone",
        ordinal,
      });
      usedNames.add(cloneName);
      plans.push({
        provenance,
        cloneName,
        argTypes: group.argTypes,
        calls: group.calls,
      });
    }
    if (plans.length > 0) planByCallee.set(calleeUnitId, plans);
  }

  if (planByCallee.size === 0) {
    return {
      module: mod,
      cloneSignatures: new Map(),
      cloneOrigins: new Map(),
      cloneUnitProvenance: new Map(),
    };
  }

  // -------------------------------------------------------------------------
  // Step 4 — pass-end growth guard.
  //
  // Sum new instructions across every planned clone; abandon the pass if
  // the total exceeds the budget. Evaluated AFTER all plans are collected
  // so compositional blow-ups (A→B→C each cloned N times) are visible.
  // -------------------------------------------------------------------------
  const originalSize = countModuleInstrs(mod);
  let newInstrs = 0;
  for (const [calleeUnitId, plans] of planByCallee) {
    const calleeSize = countInstrs(byUnitId.get(calleeUnitId)!);
    newInstrs += plans.length * calleeSize;
  }
  if (newInstrs > originalSize * GROWTH_BUDGET) {
    return {
      module: mod,
      cloneSignatures: new Map(),
      cloneOrigins: new Map(),
      cloneUnitProvenance: new Map(),
    };
  }

  // -------------------------------------------------------------------------
  // Step 5 — build clones (fresh IrFunctions).
  // -------------------------------------------------------------------------
  const clonedFuncs: IrFunction[] = [];
  const cloneSignatures = new Map<IrUnitId, MonomorphizeCloneSignature>();
  const cloneOrigins = new Map<IrUnitId, IrUnitId>();
  const cloneUnitProvenance = new Map<IrUnitId, IrDerivedUnitProvenance>();
  for (const [calleeUnitId, plans] of planByCallee) {
    const callee = byUnitId.get(calleeUnitId)!;
    for (const plan of plans) {
      const cloneUnitId = plan.provenance.id;
      const { fn: clone, returnType } = cloneWithParamTypes(
        callee,
        cloneUnitId,
        plan.cloneName,
        plan.argTypes,
        registry,
      );
      clonedFuncs.push(clone);
      cloneSignatures.set(cloneUnitId, {
        name: plan.cloneName,
        params: plan.argTypes,
        returnType,
      });
      cloneOrigins.set(cloneUnitId, plan.provenance.parentId);
      cloneUnitProvenance.set(cloneUnitId, plan.provenance);
    }
  }

  // -------------------------------------------------------------------------
  // Step 6 — rewrite call sites in their source functions.
  // -------------------------------------------------------------------------
  const targets = new Map<IrUnitId, Map<IrInstr, IrFuncRef>>();
  for (const plans of planByCallee.values())
    for (const { provenance, cloneName, calls } of plans) {
      const clone = irUnitFuncRef({ unitId: provenance.id, name: cloneName });
      for (const { callerUnitId, call } of calls) {
        const inCaller = targets.get(callerUnitId) ?? new Map<IrInstr, IrFuncRef>();
        targets.set(callerUnitId, inCaller.set(call, clone));
      }
    }
  const rewrittenFuncs = mod.functions.map((fn) => {
    const inCaller = targets.get(fn.unitId);
    return inCaller ? redirectCalls(fn, inCaller) : fn;
  });

  return {
    module: { functions: [...rewrittenFuncs, ...clonedFuncs] },
    cloneSignatures,
    cloneOrigins,
    cloneUnitProvenance,
  };
}

// ---------------------------------------------------------------------------
// Helpers — monomorphizability gate
// ---------------------------------------------------------------------------

/**
 * A callee is safely cloneable iff:
 *   - single-block
 *   - body ≤ MAX_CALLEE_SIZE instructions
 *   - body instructions do NOT reference any parameter as an operand
 *     (so retyping params cannot invalidate any operation)
 *   - terminator is a `return` of one value (and single-block means that's
 *     the only terminator shape)
 */
function isMonomorphizable(fn: IrFunction): boolean {
  if (hasCountedStringAppend(fn)) return false;
  if (fn.blocks.length !== 1) return false;
  const block = fn.blocks[0]!;
  if (block.instrs.length > MAX_CALLEE_SIZE) return false;
  if (block.terminator.kind !== "return" || block.terminator.values.length !== 1) return false;

  const params = new Set<number>(fn.params.map(({ value }) => value));
  // Nested ones too: a loop or `try` buffer reads a parameter as well (#7448 review — a
  // `for (…; i < x; …)` body was cloned with `x` retyped under it).
  const packed = readingOf(fn);
  let readsParam = false;
  for (const instr of packed.inOrder()) packed.forEachOperand(instr, (value) => (readsParam ||= params.has(value)));
  return !readsParam;
}

// ---------------------------------------------------------------------------
// Helpers — size accounting
// ---------------------------------------------------------------------------

function countInstrs(fn: IrFunction): number {
  let n = 0;
  for (const b of fn.blocks) n += b.instrs.length;
  return n;
}

function countModuleInstrs(mod: IrModule): number {
  let n = 0;
  for (const fn of mod.functions) n += countInstrs(fn);
  return n;
}

// ---------------------------------------------------------------------------
// Helpers — tuple key + name suffix
// ---------------------------------------------------------------------------

function tupleKey(types: readonly IrType[]): string {
  return types.map(irTypeKey).join(",");
}

function irTypeKey(t: IrType): string {
  if (t.kind === "support-ref")
    return `support-ref|${t.ref.binding.bindingId.length}:${t.ref.binding.bindingId}|nullable:${t.nullable ? 1 : 0}`;
  if (t.kind === "val") return `v:${valTypeKey(t.val)}`;
  if (t.kind === "string") return "s";
  if (t.kind === "vec") return `vec:${irTypeKey(t.elementType)}${t.nullable ? "?" : ""}`;
  if (t.kind === "object") {
    return `o:{${t.shape.fields.map((f) => `${f.name}:${irTypeKey(f.type)}`).join(",")}}`;
  }
  if (t.kind === "closure") {
    const ps = t.signature.params.map(irTypeKey).join(",");
    return `c:(${ps})->${t.signature.returnType === null ? "void" : irTypeKey(t.signature.returnType)}`;
  }
  if (t.kind === "callable") {
    const ps = t.signature.params.map(irTypeKey).join(",");
    return `cb:(${ps})->${t.signature.returnType === null ? "void" : irTypeKey(t.signature.returnType)}`;
  }
  if (t.kind === "class") return `cls:${t.shape.classId}`;
  // Slice 10 (#1169i): extern is keyed solely on className.
  if (t.kind === "extern") return `ext:${t.className}`;
  if (t.kind === "fnctor") {
    return irFnctorShapeKey(t.shape);
  }
  // #1926 — union members / boxed inner are IrTypes; recurse via irTypeKey.
  if (t.kind === "union") {
    const parts = [...t.members].map(irTypeKey).sort();
    return `u:${parts.join("|")}`;
  }
  // #2949 — dynamic keyed with its optional JsTag refinement (distinct
  // refinements are distinct types under irTypeEquals; keys must match that).
  if (t.kind === "dynamic") return t.tag === undefined ? "dyn" : `dyn:${t.tag}`;
  return `b:${irTypeKey(t.inner)}`;
}

function valTypeKey(v: ValType): string {
  if (v.kind === "ref" || v.kind === "ref_null") {
    return `${v.kind}#${(v as { typeIdx: number }).typeIdx}`;
  }
  return v.kind;
}

/** Human-friendly suffix for a specialization: `identity$f64`, `identity$externref`, etc. */
function nameSuffixFor(types: readonly IrType[]): string {
  return types
    .map((type) => (type.kind === "class" ? `class_${type.shape.className}` : simplifyForName(irTypeKey(type))))
    .join("_");
}

function simplifyForName(s: string): string {
  // Strip the `v:`/`u:`/`b:` tag — the clone name is for humans; resolution
  // goes through the name→IrFunction map in ctx.
  if (s.startsWith("v:")) return s.slice(2);
  if (s.startsWith("u:")) return `union_${s.slice(2).replace(/\|/g, "_")}`;
  if (s.startsWith("b:")) return `boxed_${s.slice(2)}`;
  if (s.startsWith("fnctor:")) return `fnctor_${s.slice("fnctor:".length)}`;
  return s;
}

function uniquifyName(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}#${i}`;
    if (!used.has(candidate)) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Helpers — clone construction
// ---------------------------------------------------------------------------

/**
 * Deep-copy `callee` into a new IrFunction with `cloneName`, retyping each
 * parameter to the corresponding entry in `newParamTypes`. Also computes
 * and returns the clone's single return type (V1 restricts clones to
 * single-return, single-block shapes).
 *
 * Because `isMonomorphizable` guarantees no instruction consumes a param as
 * an operand, instruction-level resultTypes remain valid verbatim. Only the
 * function's own params (and downstream `fn.resultTypes`) shift.
 */
function cloneWithParamTypes(
  callee: IrFunction,
  cloneUnitId: IrUnitId,
  cloneName: string,
  newParamTypes: readonly IrType[],
  registry?: AllocSiteRegistry,
): { fn: IrFunction; returnType: IrType } {
  if (newParamTypes.length !== callee.params.length) {
    throw new Error(
      `ir/monomorphize: param-arity mismatch cloning ${callee.name}: expected ${callee.params.length}, got ${newParamTypes.length}`,
    );
  }

  // Param SSA ids are preserved verbatim (isMonomorphizable ensured nothing
  // in the body consumes them as operands, so no renaming is needed).
  const newParams: IrParam[] = callee.params.map((p, i) => ({
    value: p.value,
    type: newParamTypes[i]!,
    name: p.name,
  }));

  // Check the single-block return before minting any clone allocations.
  const oldBlock = callee.blocks[0]!;
  // Compute return type from the (single) return terminator.
  const term = oldBlock.terminator;
  if (term.kind !== "return") {
    throw new Error(`ir/monomorphize: clone ${cloneName} has non-return terminator`);
  }
  if (term.values.length !== 1) {
    throw new Error(`ir/monomorphize: clone ${cloneName} has ${term.values.length} return values; V1 requires 1`);
  }
  const returnValueId = term.values[0]!;
  const returnType = deriveReturnType(returnValueId, newParams, oldBlock.instrs, callee);

  const fn: IrFunction = {
    unitId: cloneUnitId,
    name: cloneName,
    params: newParams,
    resultTypes: [returnType],
    // A clone is a distinct runtime allocation set, so its alloc sites must not share the source's ids (#1586).
    blocks: copiedBlocks(callee, cloneUnitId, registry),
    exported: false,
    valueCount: callee.valueCount,
  };
  return { fn, returnType };
}

/**
 * Determine the return type of a monomorphized clone. Because the clone's
 * body instructions don't consume params, the return value is either:
 *   - a parameter → return type = retyped param type
 *   - an instruction result → return type = that instr's resultType
 *   - a block arg → entry block has no args in V1; this shouldn't happen
 */
function deriveReturnType(
  returnId: IrValueId,
  newParams: readonly IrParam[],
  instrs: readonly IrInstr[],
  callee: IrFunction,
): IrType {
  for (const p of newParams) {
    if (p.value === returnId) return p.type;
  }
  for (const inst of instrs) {
    if (inst.result === returnId && inst.resultType) return inst.resultType;
  }
  // Fall back to the callee's original declared return type.
  if (callee.resultTypes.length >= 1) return callee.resultTypes[0]!;
  throw new Error(`ir/monomorphize: cannot determine return type for clone of ${callee.name}`);
}

// ---------------------------------------------------------------------------
// Helpers — caller rewrites
// ---------------------------------------------------------------------------

/** `fn` with a call of the clone in the place of each call that `targets` names. */
function redirectCalls(fn: IrFunction, targets: ReadonlyMap<IrInstr, IrFuncRef>): IrFunction {
  return onPacked(fn, (packed) => {
    for (const instr of packed.inOrder()) {
      const target = targets.get(packed.sources[instr]!);
      if (target) recastInstruction(packed, instr, { ...packed.sources[instr]!, target } as IrInstrCall);
    }
    return true;
  });
}
