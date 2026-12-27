// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localSet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { MIN_TYPED_HITS, type preparedGuardedCallHeat } from "./call-target-profile.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import {
  guardedBridge,
  remapReceiverLocals,
  rewriteReceiverBody,
  type passReceiverArguments,
} from "./receiver-arguments.js";

type Direct = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
export interface InlinedGuardSite {
  readonly source: number;
  /** Physical callee of an extended, profile-checked private wrapper. */
  readonly typedEntry?: number;
  readonly arity: number;
  readonly profile: NonNullable<Extract<NeutralInstr, { op: "call" }>["callTargetProfile"]>;
}
const MAX_USES = 4;
const MAX_EXPANSION = 4096;
const MAX_WRAPPER_COST = 40;
const MAX_TYPED_EXPANSION = 4 * MAX_WRAPPER_COST;

// Past the two original miss branches both paths must be straight-line.
// Reject any later fusion that introduced locals, additional exits or nested control.
function straight(ops: NeutralInstr[]) {
  return ops.every(
    ({ op }) =>
      op === "local.get" ||
      op === "global.get" ||
      op === "object.as" ||
      op === "object.null" ||
      op === "i32.const" ||
      op === "call",
  );
}

export function inlineGuardedMethods<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: M,
  direct: Direct | undefined,
  authenticated?: WeakMap<NeutralInstr, InlinedGuardSite>,
  typedWrappers?: ReadonlyMap<number, number>,
  heat?: ReturnType<typeof preparedGuardedCallHeat>,
): M {
  if (!direct?.size || mod.imports.length) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  function candidate(index: number, entry: number, call: number) {
    const fn = mod.functions[index];
    const hit = fn?.body[0];
    const sig = fn && types[fn.typeIdx]?.definition;
    if (
      !fn ||
      fn.exported ||
      fn.locals.length ||
      sig?.kind !== "func" ||
      sig.results.length !== 1 ||
      sig.params.length > 8 ||
      sig.params.some((type) => type.kind !== "anyref" && type.kind !== "i32" && type.kind !== "ref_null") ||
      hit?.op !== "block" ||
      !guardedBridge(hit, types) ||
      target(hit.body[call]) !== entry ||
      hit.body.at(-1)?.op !== "return" ||
      !straight(hit.body.slice(10, -1)) ||
      !straight(fn.body.slice(1))
    )
      return;
    const cost = hit.body.length + fn.body.length + sig.params.length;
    if (cost > MAX_WRAPPER_COST) return;
    // The guard's br_if 0 still leaves only the inner block. Its one
    // successful return now exits the enclosing result block.
    const body: NeutralInstr[] = [
      { ...hit, body: [...hit.body.slice(0, -1), { op: "br", depth: 1 }] },
      ...fn.body.slice(1),
    ];
    const tag = hit.body[7];
    const dispatcher = target(fn.body.at(-1));
    const miss = dispatcher === undefined ? undefined : mod.functions[dispatcher];
    const missType = miss && types[miss.typeIdx]?.definition;
    const source = tag?.op === "i32.const" ? tag.value : undefined;
    const arity = missType?.kind === "func" ? missType.params.length - 2 : undefined;
    return { body, cost, entry, params: sig.params, result: sig.results[0]!, uses: 0, call, source, arity };
  }

  const plans = new Map<number, NonNullable<ReturnType<typeof candidate>>>();
  for (const [index, { entry, call }] of direct) {
    const plan = candidate(index, entry, call);
    if (plan) plans.set(index, plan);
  }
  const sources = mod.invocationContext?.sourceMethods;
  const typedUnits = new Map<number, string>();
  if (typedWrappers?.size && authenticated && sources && heat?.size) {
    const units = new Map(sources.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t.unitId]));
    for (const [wrapper, entry] of typedWrappers) {
      const hit = mod.functions[wrapper]?.body[0];
      if (direct.has(wrapper) || hit?.op !== "block") continue;
      // Word forwarding can append additional operands after the adapter
      // was created. Require the exact registered hit just before return.
      const plan = candidate(wrapper, entry, hit.body.length - 2);
      if (!plan || plan.source === undefined || plan.arity === undefined) continue;
      const unit = units.get(plan.source);
      if (!unit) continue;
      typedUnits.set(wrapper, unit);
      plans.set(wrapper, plan);
    }
  }
  if (!plans.size) return mod;

  // Count and emit precisely the same copies. A cold or unprofiled use of
  // a typed bridge keeps its original call and consumes no expansion budget.
  function eligible(op: NeutralInstr) {
    const id = target(op);
    if (id === undefined) return;
    const plan = plans.get(id);
    if (!plan) return;
    const unit = typedUnits.get(id);
    if (unit === undefined) return plan;
    const profile = op.op === "call" && op.prototypeMethod ? op.callTargetProfile : undefined;
    if (!profile) return;
    const edge = heat?.get(profile.unitId)?.get(profile.value)?.get(unit);
    if (edge?.inline && edge.inline.arity === plan.arity && edge.hits >= MIN_TYPED_HITS) return plan;
  }

  // A shared arm emits a copy per incoming edge. Traverse only enough
  // occurrences of each array to disqualify even exponentially shared sites.
  const callers = new Set<number>();
  for (const [index, fn] of mod.functions.entries()) {
    const visits = new WeakMap<NeutralInstr[], number>();
    const pending = [fn.body];
    while (pending.length) {
      const ops = pending.pop()!;
      const count = visits.get(ops) ?? 0;
      if (count > MAX_USES) continue;
      visits.set(ops, count + 1);
      for (const op of ops) {
        walkChildren(op, (child) => pending.push(child));
        const plan = eligible(op);
        if (!plan) continue;
        plan.uses++;
        callers.add(index);
      }
    }
  }
  // The ordinary lane is often saturated before private bridges are
  // considered. Limit these separately without displacing existing plans.
  const remaining = [MAX_EXPANSION, MAX_TYPED_EXPANSION];
  for (const [index, plan] of plans) {
    const cost = plan.cost * plan.uses;
    const lane = typedUnits.has(index) ? 1 : 0;
    if (!plan.uses || plan.uses > MAX_USES || cost > remaining[lane]!) plans.delete(index);
    else remaining[lane] = remaining[lane]! - cost;
  }
  if (!plans.size) return mod;
  const functions = [...mod.functions];
  for (const index of callers) {
    const fn = functions[index]!;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || direct.has(index)) continue;
    const locals = [...fn.locals];
    const body = rewriteReceiverBody(fn.body, (op, _ops, _at, out) => {
      const plan = eligible(op);
      if (!plan) return false;
      // Operands are already evaluated. Pop them before entering the
      // block, preserving any earlier values on the caller's stack.
      const base = sig.params.length + locals.length;
      for (const type of plan.params) locals.push({ name: "methodArg" + locals.length, type });
      for (let i = plan.params.length - 1; i >= 0; i--) out.push(localSet(base + i));
      const body = remapReceiverLocals(plan.body, (local) => base + local);
      const hit = body[0];
      if (
        authenticated &&
        op.op === "call" &&
        op.prototypeMethod &&
        op.callTargetProfile &&
        hit?.op === "block" &&
        plan.source !== undefined &&
        plan.arity !== undefined
      ) {
        const originalCall = hit.body[plan.call];
        if (originalCall?.op === "call") {
          // A unique marker belongs to this always-dominated hit, not the original shared call.
          const call = { ...originalCall };
          body[0] = { ...hit, body: [...hit.body.slice(0, plan.call), call, ...hit.body.slice(plan.call + 1)] };
          authenticated.set(call, {
            source: plan.source,
            arity: plan.arity,
            profile: op.callTargetProfile,
            ...(typedUnits.has(target(op)!) && { typedEntry: plan.entry }),
          });
        }
      }
      out.push({ op: "block", blockType: { kind: "val", type: plan.result }, body });
      return true;
    });
    if (locals.length !== fn.locals.length) functions[index] = { ...fn, locals, body };
  }
  return { ...mod, functions };
}
