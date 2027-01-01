// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { eqz, i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { registeredBuiltinRealm } from "./builtin-singleton-reads.js";
import { projectionRewriter } from "./closed-projection.js";
import { movePredicate, predicateShape, predicateUndefinedSource } from "./predicate-entries.js";

type Realm = ReturnType<typeof registeredBuiltinRealm>;

/** Before context lifting appends hidden operands, a direct call can pass a
 * boxed Boolean and undefined as bits. A dispatcher miss must see the real
 * undefined, so only change calls that already name the worker itself. */
export function projectDirectPredicates<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(mod: M, realm: Realm): { direct: M; realm: Realm } {
  const slots = mod.invocationContext;
  const helpers = slots?.booleanDemand;
  if (!helpers || !slots.sourceMethods || mod.imports.length) return { direct: mod, realm };
  const boxes = seek([], mod, { calls: [physicalFunctionIndex(mod, helpers.box)] });
  const missing = predicateUndefinedSource(mod, slots.sourceMethods.undefinedGlobal);
  const flat = indexPhysicalTypes(mod.types).entries;
  const adapters = new Set(slots.adapters.map((handle) => physicalFunctionIndex(mod, handle)));
  let next = mod.functions.length;
  function plan(index: number) {
    const fn = mod.functions[index]!;
    if (fn.runsLoopPasses || fn.code || adapters.has(index) || (realm && !realm.program.has(index))) return;
    const sig = flat[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || sig.params.length < 2 || sig.params.slice(-2).some((p) => p.kind !== "anyref")) return;
    const last = sig.params.length - 1;
    const shape = predicateShape(mod, fn.body, [last - 1, last], helpers!);
    if (shape?.parameters.size === 2) return { entry: next++, sig, shape, normalize: shape.needsBit.has(last - 1) };
  }
  const plans = new Map<number, ReturnType<typeof plan>>();
  const rewrite = projectionRewriter(boxes, (ops, child) => {
    const out: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      const call = op.op === "call" && boxes.callees.has(op.funcIdx) ? ops[i + 2] : undefined;
      if (
        call?.op === "call" &&
        call.prototypeMethod === undefined &&
        call.sharedMethodArity === undefined &&
        missing(ops[i + 1])
      ) {
        const index = physicalFunctionIndex(mod, call.funcIdx);
        if (!plans.has(index)) plans.set(index, plan(index));
        const direct = plans.get(index);
        if (direct) {
          // The box accepts any nonzero i32. A stored predicate needs exactly 1.
          if (direct.normalize) out.push(eqz, eqz);
          out.push(i32Const(0), { ...call, funcIdx: direct.entry });
          i += 2;
          continue;
        }
      }
      out.push(rewriteChildren(op, child));
    }
    return out;
  });
  const functions = mod.functions.map((fn) => withBody(fn, rewrite(fn.body)));
  if (next === functions.length) return { direct: mod, realm };
  // Only projected program functions are appended. Keep literal tables and builtin reads eligible.
  const program = new Set(realm?.program);
  const types = [...mod.types];
  const names = new Set(functions.map((fn) => fn.name));
  let typeIdx = flat.length;
  for (const [index, direct] of plans) {
    if (!direct) continue;
    const { entry, sig, shape } = direct;
    const projected = movePredicate(functions[index]!, sig, shape, entry, names);
    program.add(entry);
    functions[index] = projected.adapter;
    functions[entry] = projected.entry(typeIdx++);
    types.push(projected.type);
  }
  return { direct: { ...mod, functions, types }, realm: realm && { ...realm, program } };
}
