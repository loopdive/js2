// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, InvocationContextSlots, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { guardPrototypeMethods } from "./guarded-prototype-methods.js";
import { planInvocationContext } from "./invocation-context-plan.js";

const fields = [0, 1, 2] as const;
const selected = (mask: number) => fields.filter((f) => (mask & (1 << f)) !== 0);

/** Apply only to the closed scalar-ABI projection produced by internalGcCarriers. */
export function liftInvocationContext<M extends PhysicalModuleStorage & { invocationContext?: InvocationContextSlots }>(
  mod: M,
): M {
  const slots = mod.invocationContext;
  if (!slots) return mod;
  const plan = planInvocationContext(mod, slots);
  if (!plan || !plan.functionMasks.some(Boolean)) return mod;
  const { entries, privateMask, local, functionMasks, typeMasks } = plan;
  const fieldType = (f: number) => mod.globals[slots.globals[f]!]!.type;
  // Pass the extra vector as a GC reference. An indexed forward reference in an
  // earlier closure signature would otherwise change its recursive type group.
  const carrier = (f: number): ValType => (f === 2 ? { kind: "anyref" } : fieldType(f));
  const extended = (sig: FuncTypeDef, mask: number): FuncTypeDef => ({
    ...sig,
    params: [...sig.params, ...selected(mask).map(carrier)],
  });
  const signature = (idx: number) => {
    const d = entries[idx]!.definition,
      t = d.kind === "sub" ? d.type : d;
    if (t.kind !== "func") throw new Error("expected invocation function signature");
    return t;
  };
  let next = 0;
  const definition = (t: TypeDef): TypeDef => {
    if (t.kind === "rec") return { ...t, types: t.types.map(definition) };
    const mask = typeMasks[next++]!;
    if (!mask) return t;
    if (t.kind === "func") return extended(t, mask);
    if (t.kind === "sub" && t.type.kind === "func") return { ...t, type: extended(t.type, mask) };
    throw new Error("non-callable type in an invocation family");
  };
  const types = mod.types.map(definition);
  const after = canonicalTypes(types, new Map(), { id: 0 });
  // Respect nominal recursive groups, typed closures stored in aggregates, and
  // tests against original signatures, including those with no address-taken code.
  const forward = new Map<number, number>(),
    backward = new Map<number, number>();
  for (const [i, a] of plan.identities.entries()) {
    const b = after[i]!;
    if ((forward.has(a) && forward.get(a) !== b) || (backward.has(b) && backward.get(b) !== a)) return mod;
    forward.set(a, b);
    backward.set(b, a);
  }
  const variants = new Map<string, number>();
  const variant = (t: number, mask: number) => {
    if (typeMasks[t] === mask) return t;
    const key = t + "/" + mask;
    if (!variants.has(key)) {
      variants.set(key, next++);
      types.push({ ...extended(signature(t), mask), name: undefined });
    }
    return variants.get(key)!;
  };
  const functions = mod.functions.map((fn, f): WasmFunction => {
    const mask = functionMasks[f]!,
      own = local[f]!;
    if (!(mask | own) && !plan.adaptCalls.has(f) && !plan.consumers.has(f))
      return { ...fn, typeIdx: variant(fn.typeIdx, 0) };
    const arity = signature(fn.typeIdx).params.length,
      params = selected(mask);
    const locals: LocalDef[] = [...fn.locals];
    const scratch = (type: ValType) => {
      locals.push({ name: "__context_" + locals.length, type });
      return arity + params.length + locals.length - 1;
    };
    const register = fields.map((field) => {
      const i = params.indexOf(field);
      return i >= 0 ? arity + i : own & (1 << field) ? scratch(carrier(field)) : -1;
    });
    const pass = (required: number, semantic = required): Instr[] =>
      selected(required).map((field) => {
        if (semantic & (1 << field)) return { op: "local.get", index: register[field]! };
        return field === 1 ? { op: "i32.const", value: -1 } : { op: "ref.null.eq" };
      });
    const targets = new Map<number, number>();
    const memo = new WeakMap<Instr[], Instr[]>();
    function body(ops: Instr[]): Instr[] {
      const seen = memo.get(ops);
      if (seen) return seen;
      const out: Instr[] = [];
      memo.set(ops, out);
      for (let op of ops) {
        switch (op.op) {
          case "block":
          case "loop":
          case "try_table":
            op = { ...op, body: body(op.body) };
            break;
          case "if":
            op = { ...op, then: body(op.then), ...(op.else && { else: body(op.else) }) };
            break;
          case "try":
            op = {
              ...op,
              body: body(op.body),
              catches: op.catches.map((c) => ({ ...c, body: body(c.body) })),
              ...(op.catchAll && { catchAll: body(op.catchAll) }),
            };
            break;
          case "local.get":
          case "local.set":
          case "local.tee":
            if (op.index >= arity) op = { ...op, index: op.index + params.length };
            break;
          case "global.get":
          case "global.set": {
            const field = slots!.globals.indexOf(op.index);
            if (field < 0 || !(privateMask & (1 << field))) break;
            const get = op.op === "global.get";
            // A certified consumer can clear a field it never reads. Its
            // operand still evaluates, but no local can subsequently observe it.
            if (!get && register[field]! < 0) {
              out.push({ op: "drop" });
              continue;
            }
            out.push({ ...op, op: get ? "local.get" : "local.set", index: register[field]! });
            const t = fieldType(field);
            if (get && field === 2 && t.kind === "ref_null") out.push({ op: "ref.cast_null", typeIdx: t.typeIdx });
            continue;
          }
          case "call":
          case "return_call":
            {
              const callee = physicalFunctionIndex(mod, op.funcIdx);
              out.push(...pass(functionMasks[callee]!, plan!.semanticMasks[callee]!));
              if (op.op === "call" && plan!.consumers.has(callee) && privateMask & 6) {
                out.push(op);
                if (privateMask & 2 && register[1]! >= 0)
                  out.push({ op: "i32.const", value: -1 }, { op: "local.set", index: register[1]! });
                if (privateMask & 4 && register[2]! >= 0)
                  out.push({ op: "ref.null.eq" }, { op: "local.set", index: register[2]! });
                continue;
              }
            }
            break;
          case "call_ref":
          case "return_call_ref":
          case "call_indirect": {
            const need = typeMasks[op.typeIdx]!;
            if (!need) break;
            // Stack order: original operands, target. Spill only the target.
            const key = op.op === "call_indirect" ? -1 : op.typeIdx;
            if (!targets.has(key))
              targets.set(key, scratch(key < 0 ? { kind: "i32" } : { kind: "ref_null", typeIdx: key }));
            const index = targets.get(key)!;
            out.push({ op: "local.set", index }, ...pass(need), { op: "local.get", index });
            break;
          }
        }
        out.push(op);
      }
      return out;
    }
    return {
      ...fn,
      typeIdx: variant(fn.typeIdx, mask),
      locals,
      body: body((privateMask === 7 && plan.ownedBodies.get(f)) || fn.body),
    };
  });
  const wrappers = new Map<number, number>();
  const functionNames = new Set(mod.functions.map((f) => f.name));
  const external = (handle: number) => {
    const f = physicalFunctionIndex(mod, handle),
      mask = functionMasks[f]!;
    if (!mask) return handle;
    if (wrappers.has(f)) return wrappers.get(f)!;
    const fn = mod.functions[f]!,
      sig = signature(fn.typeIdx);
    const index = functions.length;
    wrappers.set(f, index);
    let name = fn.name + "__public";
    while (functionNames.has(name)) name += "_";
    functionNames.add(name);
    functions.push({
      name,
      exported: true,
      typeIdx: variant(fn.typeIdx, 0),
      locals: [],
      body: [
        ...sig.params.map((_, index): Instr => ({ op: "local.get", index })),
        ...selected(mask).map((field): Instr => ({ op: "global.get", index: slots.globals[field] })),
        { op: "call", funcIdx: handle },
      ],
    });
    return index;
  };
  const exports = mod.exports.map((e) =>
    e.desc.kind === "func" ? { ...e, desc: { ...e.desc, index: external(e.desc.index) } } : e,
  );
  const startFuncIdx = mod.startFuncIdx === undefined ? undefined : external(mod.startFuncIdx);
  // A scalar signature can itself belong to a recursive group. An embedding
  // can test an exported function against that group's exact canonical type.
  const groups = new Map<string, number[]>(),
    sequence = { id: 0 };
  const original = canonicalTypes(mod.types, groups, sequence);
  const projected = canonicalTypes(types, groups, sequence);
  for (const old of mod.exports) {
    if (old.desc.kind !== "func") continue;
    const index = physicalFunctionIndex(mod, old.desc.index);
    const was = mod.functions[index]!;
    const now = functions[wrappers.get(index) ?? index]!;
    if (original[was.typeIdx] !== projected[now.typeIdx]) return mod;
  }
  const lifted = {
    ...mod,
    functions,
    types,
    exports,
    ...(startFuncIdx !== undefined && { startFuncIdx }),
  };
  return privateMask === 7 && plan.hasPrototypeMethod && slots.sourceMethods
    ? guardPrototypeMethods(lifted, slots.sourceMethods, functionMasks)
    : lifted;
}
