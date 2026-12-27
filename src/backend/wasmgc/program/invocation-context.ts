// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { physicalFunctionSignatures } from "../../../wasm/physical/type-layout.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { i32Const as n, localSet, objectNull } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { freeName } from "./function-names.js";
import { guardSourceEntries } from "./guarded-prototype-methods.js";
import { planInvocationContext } from "./invocation-context-plan.js";
import type { CallTargetPlan } from "./call-target-profile.js";
import { inlinePublishers } from "./published-arguments.js";
import { contextFields, extendSignature, selectedFields } from "./invocation-families.js";

/** Apply only to the closed projection produced by internalGcCarriers, whose exports `closedScalarInterface` checked. */
export function liftInvocationContext<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(original: M, profile?: CallTargetPlan): M {
  const slots = original.invocationContext;
  if (!slots) return original;
  const mod = inlinePublishers(original, slots);
  const plan = planInvocationContext(mod, slots, profile);
  // Where no function needs a field, an adapter with a private copy (`local`) still saves and restores it for nothing.
  if (!plan || !(plan.functionMasks.some(Boolean) || plan.local.some(Boolean))) return original;
  const { entries, privateMask, local, functionMasks, typeMasks, semanticTypeMasks, carriers } = plan;
  const signature = physicalFunctionSignatures(entries, "expected invocation function signature");
  const types = [...plan.types];
  let next = entries.length;
  const variants = new Map<string, number>();
  const variant = (t: number, mask: number) => {
    if (typeMasks[t] === mask) return t;
    const key = t + "/" + mask;
    if (!variants.has(key)) {
      variants.set(key, next++);
      types.push({ ...extendSignature(signature(t), mask, carriers), name: undefined });
    }
    return variants.get(key)!;
  };
  const functions = mod.functions.map((fn, f): WasmFunction<NeutralInstr> => {
    const mask = functionMasks[f]!,
      own = local[f]!;
    if (!(mask | own) && !plan.adaptCalls.has(f) && !plan.consumers.has(f))
      return { ...fn, typeIdx: variant(fn.typeIdx, 0) };
    const arity = signature(fn.typeIdx).params.length,
      params = selectedFields(mask);
    const locals: LocalDef[] = [...fn.locals];
    const scratch = (type: ValType) => {
      locals.push({ name: "__context_" + locals.length, type });
      return arity + params.length + locals.length - 1;
    };
    const register = contextFields.map((field) => {
      const i = params.indexOf(field);
      return i >= 0 ? arity + i : own & (1 << field) ? scratch(carriers[field]!) : -1;
    });
    const pass = (required: number, semantic: number): NeutralInstr[] =>
      selectedFields(required).map((field) => {
        if (semantic & (1 << field)) return { op: "local.get", index: register[field]! };
        return field === 1 ? { op: "i32.const", value: -1 } : { op: "object.null", type: COMPARABLE_OBJECT };
      });
    const targets = new Map<number, number>();
    /** What a callee leaves of the count and the further arguments that it took: nothing. */
    const consumed: NeutralInstr[] = [
      ...(privateMask & 2 && register[1]! >= 0 ? [n(-1), localSet(register[1]!)] : []),
      ...(privateMask & 4 && register[2]! >= 0 ? [objectNull(COMPARABLE_OBJECT), localSet(register[2]!)] : []),
    ];
    const publishes = plan.published.get(f);
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function body(ops: NeutralInstr[]): NeutralInstr[] {
      const seen = memo.get(ops);
      if (seen) return seen;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let op of ops) {
        switch (op.op) {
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
            const t = mod.globals[slots!.globals[field]!]!.type;
            if (get && field === 2 && t.kind === "ref_null")
              out.push({ op: "object.as", type: t.typeIdx, nullable: true });
            continue;
          }
          case "call":
          case "return_call":
            {
              const callee = physicalFunctionIndex(mod, op.funcIdx);
              out.push(...pass(functionMasks[callee]!, plan!.semanticMasks[callee]!));
              if (
                op.op === "call" &&
                (plan!.consumers.has(callee) || (publishes?.has(op) && !plan!.extrasReaders.has(callee)))
              ) {
                out.push(op, ...consumed);
                continue;
              }
            }
            break;
          case "function.call":
          case "function.tail_call":
          case "call_indirect": {
            const callee = "type" in op ? op.type : op.typeIdx;
            const need = typeMasks[callee]!;
            if (!need) break;
            // Stack order: original operands, target. Spill only the target.
            const key = op.op === "call_indirect" ? -1 : callee;
            if (!targets.has(key))
              targets.set(key, scratch(key < 0 ? { kind: "i32" } : { kind: "ref_null", typeIdx: key }));
            const index = targets.get(key)!;
            out.push({ op: "local.set", index }, ...pass(need, semanticTypeMasks[callee]!), {
              op: "local.get",
              index,
            });
            if (publishes?.has(op) && op.op === "function.call") {
              out.push(op, ...consumed);
              continue;
            }
            break;
          }
          default:
            op = rewriteChildren(op, body);
        }
        out.push(op);
      }
      return out;
    }
    return {
      ...fn,
      typeIdx: variant(fn.typeIdx, mask),
      locals,
      // An adapter that clears the construct record on a throw keeps its handler for that.
      body: body((privateMask === 7 && slots.constructRecord.length === 0 && plan.ownedBodies.get(f)) || fn.body),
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
    functions.push({
      name: freeName(functionNames, `${fn.name}__public`),
      exported: true,
      typeIdx: variant(fn.typeIdx, 0),
      locals: [],
      body: [
        ...sig.params.map((_, index): PlainInstr => ({ op: "local.get", index })),
        ...selectedFields(mask).map((field): PlainInstr => ({ op: "global.get", index: slots.globals[field] })),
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
  const before = canonicalTypes(mod.types, groups, sequence);
  const projected = canonicalTypes(types, groups, sequence);
  for (const old of mod.exports) {
    if (old.desc.kind !== "func") continue;
    const index = physicalFunctionIndex(mod, old.desc.index);
    const was = mod.functions[index]!;
    const now = functions[wrappers.get(index) ?? index]!;
    if (before[was.typeIdx] !== projected[now.typeIdx]) return original;
  }
  const lifted = {
    ...mod,
    functions,
    types,
    exports,
    ...(startFuncIdx !== undefined && { startFuncIdx }),
  };
  return privateMask === 7 && plan.entrySites
    ? guardSourceEntries(lifted, plan.entrySites, functionMasks, slots.booleanDemand)
    : lifted;
}
