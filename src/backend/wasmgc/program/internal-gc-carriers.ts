// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, RealmCopySlots, TypeDef } from "../../../wasm/model/module-records.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { liftInvocationContext } from "./invocation-context.js";
import { copyRealms } from "./realm-copies.js";
import type { PropertyReadTrainingRequest } from "./property-read-profile.js";
import { shareLocalsAndProfile } from "./inline-own-data-read.js";
import { specializeNumberRegions } from "./number-regions.js";
import { fusePropertyReads } from "./fused-property-read.js";
import { replaceTailFrames } from "./tail-frames.js";
import { outlineFailureArms } from "./cold-branches.js";

/** `WasmModule.javaScriptExports`, for the storage the projection works on. */
type JavaScriptReadModule = PhysicalModuleStorage<NeutralInstr> & { readonly javaScriptExports?: ReadonlySet<string> };

/**
 * The passes over a whole program, before its backend decides how objects are stored. (#8731) It is the one switch
 * of proper tail calls: the WASI target does not come here, until its engines are tested with them.
 */
export function finalizeInternalGcProgram<
  M extends JavaScriptReadModule & { invocationContext?: InvocationContextSlots; realmCopies?: RealmCopySlots },
>(program: M, profiling?: PropertyReadTrainingRequest<M>): M {
  const mod = copyRealms(program);
  const closed = internalGcCarriers(mod);
  if (closed === mod) return shareLocalsAndProfile(replaceTailFrames(mod), profiling);
  return fusePropertyReads(mod, liftInvocationContext(closed), profiling, (fused) =>
    replaceTailFrames(specializeNumberRegions(mod, outlineFailureArms(fused))),
  );
}

const ANY: ValType = { kind: "anyref" };
const scalar = (t: ValType) => ["i32", "i64", "f32", "f64"].includes(t.kind);

/** Project a closed Prepared Standalone module's extern carrier onto the GC hierarchy at emission.
 * The embedding only handles numbers or memory. An internal, unexported exception tag cannot be
 * supplied to Exception.getArg outside the module. Imported/exported tags and reference boundaries
 * keep the original model, except (#8773) the exports only JavaScript reads. Preserve producer-owned
 * instructions and sharing between nested bodies.
 */
export function internalGcCarriers<M extends JavaScriptReadModule>(mod: M): M {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref"))
    return mod;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = new Set<number>();
  const addressTaken = new Set<number>();
  const addr = (index: number) => addressTaken.add(mod.functions[physicalFunctionIndex(mod, index)]!.typeIdx);
  for (const { name, desc } of mod.exports) {
    if (mod.javaScriptExports?.has(name)) continue;
    switch (desc.kind) {
      case "memory":
        break;
      case "global":
        if (!scalar(mod.globals[desc.index]!.type)) return mod;
        break;
      case "func": {
        const index = mod.functions[physicalFunctionIndex(mod, desc.index)]!.typeIdx;
        const d = flat[index]!.definition,
          t = d.kind === "sub" ? d.type : d;
        if (t.kind !== "func" || !t.params.every(scalar) || !t.results.every(scalar)) return mod;
        publicTypes.add(index);
        break;
      }
      default:
        return mod;
    }
  }

  let eligible = true,
    conversions = 0;
  const value = (t: ValType): ValType => {
    if (t.kind === "ref_extern" || ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)) eligible = false; // Preserve non-null extern signatures.
    return t.kind === "externref" ? ANY : t;
  };
  const definition = (t: TypeDef): TypeDef => {
    switch (t.kind) {
      case "func":
        return { ...t, params: t.params.map(value), results: t.results.map(value) };
      case "array":
        return { ...t, element: value(t.element) };
      case "struct":
        return { ...t, fields: t.fields.map((f) => ({ ...f, type: value(f.type) })) };
      case "sub":
        return { ...t, type: definition(t.type) as typeof t.type };
      case "rec":
        return { ...t, types: t.types.map(definition) };
    }
  };
  const types = mod.types.map(definition);
  if (!eligible) return mod;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function body(ops: NeutralInstr[]): NeutralInstr[] {
    const cached = memo.get(ops);
    if (cached) return cached;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (let op of ops) {
      if (op.op === "value.from_object" || op.op === "value.to_object") {
        conversions++;
        continue;
      }
      if ("blockType" in op && op.blockType.kind === "val")
        op = { ...op, blockType: { kind: "val", type: value(op.blockType.type) } };
      switch (op.op) {
        case "block":
        case "loop":
        case "try_table":
          op = { ...op, body: body(op.body) };
          break;
        case "if":
          op = { ...op, then: body(op.then), ...(op.else && { else: body(op.else) }) };
          break;
        case "function.value":
          addr(op.function);
          break;
        case "value.null":
          // eqref is a subtype of anyref and has the same null value.
          op = { op: "object.null", type: COMPARABLE_OBJECT };
          break;
      }
      out.push(op);
    }
    return out;
  }

  const functions = mod.functions.map((f) => ({
    ...f,
    locals: f.locals.map((l) => ({ ...l, type: value(l.type) })),
    body: body(f.body),
  }));
  const globals = mod.globals.map((g) => ({ ...g, type: value(g.type), init: body(g.init) }));
  const elements = mod.elements.map((e) => {
    e.funcIndices.forEach(addr);
    return { ...e, offset: body(e.offset) };
  });
  if (!eligible || !conversions) return mod;

  // If two types become interchangeable, a cast or indirect call could start succeeding.
  // Distinct direct-only function signatures can coalesce: no reference of either can reach such a test.
  const groups = new Map<string, number[]>(),
    next = { id: 0 };
  const before = canonicalTypes(mod.types, groups, next),
    after = canonicalTypes(types, groups, next);
  if ([...publicTypes].some((i) => before[i] !== after[i])) return mod;
  for (const i of addressTaken) {
    const d = flat[i]!.definition;
    if (d.kind === "sub" && d.superType !== null) addressTaken.add(d.superType);
  }
  const observable = new Set<number>();
  const original = new Map<number, number>();
  const collisions = new Set<number>();
  for (const [i, id] of after.entries()) {
    const d = flat[i]!.definition;
    if ((d.kind === "sub" ? d.type : d).kind !== "func" || addressTaken.has(i)) observable.add(id);
    if (original.has(id) && original.get(id) !== before[i]) collisions.add(id);
    original.set(id, before[i]!);
  }
  if ([...collisions].some((id) => observable.has(id))) return mod;
  return { ...mod, types, functions, globals, elements };
}
