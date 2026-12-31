// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localSet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { MIN_TYPED_HITS, type preparedGuardedCallHeat } from "./call-target-profile.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { openingBlock, type Packed, withLocals, withReplacedRows } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes, supertypeOf } from "../../../wasm/physical/type-layout.js";
import { calleeIn, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { guardedBridge, type passReceiverArguments } from "./receiver-arguments.js";

type ReceiverCalls = NonNullable<ReturnType<typeof passReceiverArguments>>;
/** What is known about calls that no guard protects any longer, by their rows. */
export type InlinedGuardSites = Map<number, InlinedGuardSite>;
interface InlinedGuardSite {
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
  mod: Packed<M>,
  direct: ReceiverCalls["direct"] | undefined,
  authenticated?: InlinedGuardSites,
  typedWrappers?: ReadonlyMap<number, number>,
  heat?: ReturnType<typeof preparedGuardedCallHeat>,
  adapted?: ReceiverCalls["adapted"],
): Packed<M> {
  if (!direct || (!direct.size && !adapted?.size) || mod.imports.length) return mod;
  const { code } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const callee = calleeIn(mod);
  const sources = mod.invocationContext?.sourceMethods;
  const units =
    sources && heat?.size
      ? new Map(sources.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t.unitId]))
      : undefined;
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  // The value adapter may have changed since view projection. Require the
  // entire current body to discard only the closure and forward the rest
  // (including the receiver and its view) in the original order.
  function project(ops: NeutralInstr[], call: number, adapter: number, entry: number) {
    const fn = mod.functions[adapter];
    const sig = fn && types[fn.typeIdx]?.definition;
    if (!fn || fn.exported || fn.locals.length || sig?.kind !== "func") return;
    const start = code.start(fn.list);
    const invoke = code.end(fn.list) - 2;
    if (!sig.params.length || invoke - start !== sig.params.length - 1) return;
    for (let row = start; row < invoke; row++) if (!code.is(row, "local.get", row - start + 1)) return;
    if (
      callee(invoke) !== entry ||
      !code.is(invoke + 1, "return") ||
      call !== ops.length - 2 ||
      call !== 11 + sig.params.length ||
      ops[1]?.op !== "object.is" ||
      ops[1].nullable ||
      ops[10]?.op !== "local.get" ||
      ops[10].index !== 1 ||
      ops[11]?.op !== "object.as" ||
      !ops.slice(12, call).every((op) => op.op === "local.get")
    )
      return;
    // The guard tested the very same local. Only a cast to that carrier
    // or a declared ancestor is redundant on its successful edge.
    let carrier = ops[1].type;
    while (carrier !== ops[11].type) {
      const parent = supertypeOf(types[carrier]?.definition);
      if (parent == null || parent < 0 || parent >= carrier) return;
      carrier = parent;
    }
    return invoke;
  }
  function candidate(index: number, entry: number, call: number, adapter?: number) {
    const fn = mod.functions[index];
    const sig = fn && types[fn.typeIdx]?.definition;
    if (
      !fn ||
      fn.exported ||
      fn.locals.length ||
      sig?.kind !== "func" ||
      sig.results.length !== 1 ||
      sig.params.length > 8 ||
      sig.params.some((type) => type.kind !== "anyref" && type.kind !== "i32" && type.kind !== "ref_null")
    )
      return;
    const guard = openingBlock(code, fn.list);
    if (!guard) return;
    const hit = guard.block.body;
    const miss = code.shallowOps(fn.list) as NeutralInstr[];
    if (
      !guardedBridge(guard.block, types) ||
      target(hit[call]) !== (adapter ?? entry) ||
      hit.at(-1)?.op !== "return" ||
      !straight(hit.slice(10, -1)) ||
      !straight(miss.slice(1))
    )
      return;
    const invoke = adapter === undefined ? undefined : project(hit, call, adapter, entry);
    if (adapter !== undefined && invoke === undefined) return;
    // Projection omits the guarded closure load and cast. Retain the actual
    // invoke row of the adapter, including its original call metadata.
    const cost = hit.length + miss.length + sig.params.length - (invoke === undefined ? 0 : 2);
    if (cost > MAX_WRAPPER_COST) return;
    const tag = hit[7];
    const dispatcher = target(miss.at(-1));
    const slow = dispatcher === undefined ? undefined : mod.functions[dispatcher];
    const missType = slow && types[slow.typeIdx]?.definition;
    // A closure-value adapter is not a direct source-method ABI.
    const source = adapter === undefined && tag?.op === "i32.const" ? tag.value : undefined;
    const unit = source === undefined ? undefined : units?.get(source);
    const arity = missType?.kind === "func" ? missType.params.length - 2 : undefined;
    return {
      fn,
      guard,
      invoke,
      cost,
      entry,
      params: sig.params,
      result: sig.results[0]!,
      uses: 0,
      hot: 0,
      hotOnly: false,
      typed: false,
      call,
      source,
      unit,
      arity,
    };
  }

  type Plan = NonNullable<ReturnType<typeof candidate>>;
  const plans = new Map<number, Plan>();
  for (const [index, { entry, call }] of direct) {
    const plan = candidate(index, entry, call);
    if (plan) plans.set(index, plan);
  }
  for (const [index, { entry, adapter, call }] of adapted ?? []) {
    const plan = candidate(index, entry, call, adapter);
    if (plan) plans.set(index, plan);
  }
  if (typedWrappers?.size && authenticated && units) {
    for (const [wrapper, entry] of typedWrappers) {
      const fn = mod.functions[wrapper];
      const guard = fn && openingBlock(code, fn.list);
      if (direct.has(wrapper) || !guard) continue;
      // Word forwarding can append additional operands after the adapter
      // was created. Require the exact registered hit just before return.
      const plan = candidate(wrapper, entry, guard.block.body.length - 2);
      if (!plan?.unit || plan.arity === undefined) continue;
      plan.typed = plan.hotOnly = true;
      plans.set(wrapper, plan);
    }
  }
  if (!plans.size) return mod;

  // A widely shared bridge may be hot at only one or two source calls.
  // Count and emit the same copies, preserving the guard at every site.
  function hot(row: number, plan: Plan) {
    if (!plan.unit) return false;
    const profile = methodProfile(row);
    const edge = profile && heat?.get(profile.unitId)?.get(profile.value)?.get(plan.unit);
    return edge?.inline && edge.inline.arity === plan.arity && edge.hits >= MIN_TYPED_HITS;
  }
  function eligible(row: number) {
    const id = callee(row);
    const plan = id === undefined ? undefined : plans.get(id);
    if (plan && (!plan.hotOnly || hot(row, plan))) return plan;
  }
  function methodProfile(row: number) {
    const op = code.part(row);
    return op?.op === "call" && op.prototypeMethod ? op.callTargetProfile : undefined;
  }

  // A shared arm emits a copy per incoming edge. Traverse only enough
  // occurrences of each list to disqualify even exponentially shared sites.
  const callers = new Set<number>();
  const mayHoldSite = code.holding((row) => !!eligible(row));
  for (const [index, fn] of mod.functions.entries()) {
    const visits = new Map<number, number>();
    const pending = [fn.list];
    for (let list = pending.pop(); list !== undefined; list = pending.pop()) {
      const count = visits.get(list) ?? 0;
      if (count > MAX_USES || !mayHoldSite(list)) continue;
      visits.set(list, count + 1);
      for (let row = code.start(list); row < code.end(list); row++) {
        pending.push(...Array.from(code.nestedIn(row)));
        const plan = eligible(row);
        if (!plan) continue;
        plan.uses++;
        if (units && !plan.typed && hot(row, plan)) plan.hot++;
        callers.add(index);
      }
    }
  }
  // The ordinary lane is often saturated before private bridges are
  // considered. Limit these separately without displacing existing plans.
  const remaining = [MAX_EXPANSION, MAX_TYPED_EXPANSION, MAX_TYPED_EXPANSION];
  for (const [index, plan] of plans) {
    if (plan.uses > MAX_USES && plan.hot) {
      plan.hotOnly = true;
      plan.uses = plan.hot;
    }
    const cost = plan.cost * plan.uses;
    const lane = plan.typed ? 1 : adapted?.has(index) ? 2 : 0;
    if (!plan.uses || plan.uses > MAX_USES || cost > remaining[lane]!) plans.delete(index);
    else remaining[lane] = remaining[lane]! - cost;
  }
  if (!plans.size) return mod;
  // The guard's br_if 0 still leaves only the inner block. Its one
  // successful return now exits the enclosing result block.
  const bodies = new Map(
    Array.from(plans.values(), (plan) => {
      const [row, ...miss] = code.rowsOf(plan.fn.list) as [number, ...number[]];
      const fast = code.rowsOf(plan.guard.list).slice(0, -1);
      if (plan.invoke !== undefined) {
        fast.splice(10, 2);
        fast[fast.length - 1] = plan.invoke;
      }
      const hit = code.add([...fast, { op: "br", depth: 1 }]);
      return [plan, code.add([{ of: row, nested: [hit] }, ...miss])];
    }),
  );
  const isSought = code.holding((row) => !!eligible(row));
  const functions = [...mod.functions];
  for (const index of callers) {
    const fn = functions[index]!;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || direct.has(index)) continue;
    const locals = [...fn.locals];
    const list = withReplacedRows(code, fn.list, isSought, (row, out) => {
      const plan = eligible(row);
      if (!plan) return false;
      // Operands are already evaluated. Pop them before entering the
      // block, preserving any earlier values on the caller's stack.
      const base = sig.params.length + locals.length;
      for (const type of plan.params) locals.push({ name: "methodArg" + locals.length, type });
      for (let i = plan.params.length - 1; i >= 0; i--) out.push(localSet(base + i));
      const body = withLocals(code, bodies.get(plan)!, (local) => base + local);
      const { source, arity } = plan;
      const profile = methodProfile(row);
      if (authenticated && profile && source !== undefined && arity !== undefined) {
        // This row is a call of its own, always behind the guard, not the wrapper's call.
        authenticated.set(code.start(openingBlock(code, body)!.list) + plan.call, {
          source,
          arity,
          profile,
          ...(plan.typed && { typedEntry: plan.entry }),
        });
      }
      const block: NeutralInstr = { op: "block", blockType: { kind: "val", type: plan.result }, body: [] };
      out.push({ of: block, nested: [body] });
      return true;
    });
    if (locals.length !== fn.locals.length) functions[index] = { ...fn, locals, list };
  }
  return { ...mod, functions };
}
