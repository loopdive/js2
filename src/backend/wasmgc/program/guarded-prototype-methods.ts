// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FuncTypeDef,
  StructTypeDef,
  InvocationContextSlots,
  WasmFunction,
} from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import { methodCandidates } from "../../../shared/contracts/method-candidates.js";
import { freeName } from "./function-names.js";
import { predicateFlow } from "./predicate-flow.js";
import {
  callbackProbeLimit,
  callbackUnits,
  guardedHitCounters,
  uniqueCallbackSites,
  type CallTargetPlan,
} from "./call-target-profile.js";
import { polymorphicMethod, type TagCarrier } from "./polymorphic-methods.js";
import {
  movePredicate,
  projectPredicateInputs,
  predicateShape,
  predicateUndefinedSource,
  type PredicateShape,
} from "./predicate-entries.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { scopeScanGuardTargets } from "../../../shared/contracts/scope-scan-guard.js";
import { CLOSURE_CAPTURE_FIELD_BASE } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { mayContain, seek } from "../../../wasm/physical/code-columns.js";

/** The method objects and the calls that may enter one. */
const SITES = seek(["record.new", "call"]);

type Resources = NonNullable<InvocationContextSlots["sourceMethods"]>;
type Allocation = Extract<NeutralInstr, { op: "record.new" }>;

type MethodTarget = Resources["targets"][number];

interface MethodPlan {
  shape?: PredicateShape;
  readonly demanded: Set<number>;
  sig: FuncTypeDef;
  arity: number;
  entry?: number;
  truthEntry?: number;
}
interface GuardedCall {
  target: MethodTarget;
  index: number;
  mask: number;
  carrier: TagCarrier;
  arity: number;
  dispatcher: number;
  typeIdx: number;
  abi: FuncTypeDef;
  plan: MethodPlan;
  variants: Map<string, number>;
  counter?: number;
}

type TypedEntry = PredicateShape & { entry: number; consume: boolean; inputs: readonly number[] };

/** The private body of a predicate, once some call has asked for it. */
function typedEntry(plan: MethodPlan, consume: boolean, inputs: readonly number[]): TypedEntry | undefined {
  const { shape } = plan;
  const entry = shape?.truthOnly && consume ? plan.truthEntry : plan.entry;
  return shape && entry !== undefined ? { ...shape, entry, consume, inputs } : undefined;
}

/** Reserve wrappers per target, fallback function and actual consumer. A shared instruction
 * can feed a branch at one occurrence and an escaping value at another. */
function methodEntries(
  functions: WasmFunction<NeutralInstr>[],
  undefinedGlobal: number,
  append: (t: FuncTypeDef) => number,
) {
  const signatures = new Map<string, number>();
  const pending = new Map<number, () => WasmFunction<NeutralInstr>>();
  const polymorphic = new Map<string | readonly GuardedCall[], number>();
  function resolve(call: GuardedCall, inputs: readonly number[], next?: NeutralInstr) {
    const { plan, index, variants, arity, abi } = call;
    const { shape } = plan;
    const consume = shape?.consumes(next) ?? false;
    const mode = Number(consume) + "/" + inputs.join(",");
    // Equal arity alone proves neither fallback function nor operand types.
    const key = call.dispatcher + "/" + mode;
    const old = variants.get(key);
    if (old !== undefined) return { funcIdx: old, consume };
    let typeIdx = call.typeIdx;
    if (consume || inputs.length) {
      const typeKey = typeIdx + "/" + mode;
      typeIdx =
        signatures.get(typeKey) ??
        append({
          kind: "func",
          params: abi.params.map((p, i) => (inputs.includes(i - 1) ? { kind: "i32" } : p)),
          results: consume ? [{ kind: "i32" }] : abi.results,
        });
      signatures.set(typeKey, typeIdx);
    }
    if (shape)
      for (const i of shape.parameters) {
        if (i > arity || inputs.includes(i)) plan.demanded.add(i);
      }
    if (shape?.truthOnly && consume) {
      plan.truthEntry ??= functions.push(functions[index]!) - 1;
    } else if (
      shape &&
      plan.entry === undefined &&
      (consume || inputs.length || shape.repeated || [...shape.parameters].some((i) => i > arity))
    ) {
      plan.entry = functions.push(functions[index]!) - 1;
    }
    // A later consumer may demand the private body. Resolve all guarded hits
    // together so a value consumer never needs to go through its public adapter.
    const funcIdx = functions.length;
    functions.push(functions[index]!);
    pending.set(funcIdx, () => methodWrapper(call, typeIdx, undefinedGlobal, typedEntry(plan, consume, inputs)));
    variants.set(key, funcIdx);
    return { funcIdx, consume };
  }
  /** One entry for every call with these candidates. They get and return JavaScript values. One test of the closure
   * serves them all: a callee with another layout than the first candidate goes to the dispatcher. */
  function resolveSeveral(calls: readonly GuardedCall[]) {
    const { arity, typeIdx, dispatcher, carrier } = calls[0]!;
    const targets = calls.map((call) => call.index).join("_");
    const key = calls.some((c) => c.counter !== undefined) ? calls : targets + "/" + dispatcher;
    const old = polymorphic.get(key);
    if (old !== undefined) return old;
    const funcIdx = functions.length;
    functions.push(functions[calls[0]!.index]!);
    pending.set(funcIdx, () =>
      polymorphicMethod(
        `__polymorphic_method_${targets}__${arity}`,
        typeIdx,
        arity,
        dispatcher,
        carrier,
        calls.map((call) => ({
          tag: call.index,
          enter: enterMethod(call, undefinedGlobal, typedEntry(call.plan, false, [])),
        })),
      ),
    );
    polymorphic.set(key, funcIdx);
    return funcIdx;
  }
  return {
    resolve,
    resolveSeveral,
    finish(names: Set<string>) {
      for (const [index, emit] of pending) {
        const wrapper = emit();
        functions[index] = { ...wrapper, name: freeName(names, wrapper.name) };
      }
      return [...pending.keys()];
    },
  };
}

/** Context lifting preserves the identity of closure allocations and calls. Collect
 * the exact sites during planning, including shared instruction sequences. */
export function guardedEntrySites(resources: Resources, profile?: CallTargetPlan) {
  const allocations = new Map<string, Allocation | null>();
  const uses = new Map<string, Set<Extract<NeutralInstr, { op: "call" }>>>();
  const scopeTargets = new Set<string>();
  const profiledAllocations = new Set<Allocation>();
  const callbacks = profile?.callbackTraining;
  const profiledTargets = callbacks ? callbackUnits(resources.targets, callbacks) : new Set<string>();
  function inspect(op: NeutralInstr) {
    if (profile && (profile.size || callbacks)) {
      if (op.op === "record.new" && op.sourceClosure && (!callbacks || profiledAllocations.size < callbackProbeLimit))
        profiledAllocations.add(op);
      if (op.op === "call" && op.callTargetProfile) {
        const { unitId, value } = op.callTargetProfile;
        for (const target of profile.get(unitId)?.get(value) ?? []) profiledTargets.add(target);
      }
    }
    if (op.op === "record.new" && op.sourceClosure?.method) {
      const id = op.sourceClosure.method;
      const previous = allocations.get(id);
      // A repeated visit to one site is harmless. Two distinct sites retire the hint.
      allocations.set(id, previous === undefined || previous === op ? op : null);
    }
    if (op.op === "call" && op.prototypeMethod) {
      for (const id of scopeScanGuardTargets(op.prototypeMethod) ?? []) scopeTargets.add(id);
      for (const id of methodCandidates(op.prototypeMethod)) uses.set(id, (uses.get(id) ?? new Set()).add(op));
    }
  }
  return {
    resources,
    allocations,
    uses,
    scopeTargets,
    profiledAllocations,
    profiledTargets,
    training: profile?.training,
    callbackTraining: !!callbacks,
    inspect,
  };
}

/** Only the closed GC projection reaches here, after the three ambient invocation slots have become explicit.
 * A private immutable tag identifies the lifted code. No JavaScript closure or receiver is rooted by a cache. */
export function guardSourceEntries<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: M,
  {
    resources,
    allocations,
    uses,
    scopeTargets,
    profiledAllocations,
    profiledTargets,
    callbackTraining,
    training,
  }: ReturnType<typeof guardedEntrySites>,
  masks: readonly number[],
  helpers?: InvocationContextSlots["booleanDemand"],
): M {
  if ((!allocations.size || (!uses.size && !scopeTargets.size)) && !profiledTargets.size) return mod;
  const targets = new Map(resources.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const dispatchers = new Map(resources.dispatchers.map((t) => [physicalFunctionIndex(mod, t.handle), t.arity]));
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types],
    functions = [...mod.functions];
  const counters = training && guardedHitCounters(mod, training);
  const tagged = new Map<number, TagCarrier>();
  const replacements = new Map<NeutralInstr, NeutralInstr[]>();
  const plans = new Map<number, MethodPlan>();
  const isUndefined = predicateUndefinedSource(mod, resources.undefinedGlobal);
  const calls = new Map<NeutralInstr, GuardedCall[]>();
  /** The call of a site with a single candidate. Only its consumer can take a result that is not a JavaScript value. */
  const soleCall = (op: NeutralInstr) => {
    const candidates = calls.get(op);
    return candidates?.length === 1 ? candidates[0] : undefined;
  };
  let nextType = entries.length;
  const reserveCarrier = (allocation: number, base: StructTypeDef) => {
    let carrier = tagged.get(allocation);
    if (!carrier) {
      carrier = { type: nextType++, field: base.fields.length };
      types.push({
        kind: "sub",
        name: "__method_tag",
        superType: allocation,
        final: true,
        type: {
          kind: "struct",
          name: "__method_tag",
          fields: [...base.fields, { name: "__method", type: { kind: "i32" }, mutable: false }],
        },
      });
      tagged.set(allocation, carrier);
    }
    return carrier;
  };

  const mark = (allocation: Allocation, carrier: TagCarrier, index: number) => {
    replacements.set(allocation, [
      { op: "i32.const", value: index },
      { ...allocation, type: carrier.type, methodTag: { ...carrier, tag: index } },
    ]);
  };
  for (const [id, allocation] of allocations) {
    const sites = uses.get(id);
    if ((!sites && !scopeTargets.has(id)) || !allocation) continue;
    const hint = allocation.sourceClosure!;
    const index = physicalFunctionIndex(mod, hint.target);
    const target = targets.get(index);
    if (!target || target.allocation !== allocation.type) continue;
    const td = entries[target.allocation]!.definition;
    const base = td.kind === "sub" ? td.type : td;
    if (base.kind !== "struct" || (td.kind === "sub" ? td.final : base.final || base.superTypeIdx === undefined))
      continue;
    const fd = entries[mod.functions[index]!.typeIdx]!.definition;
    const sig = fd.kind === "sub" ? fd.type : fd;
    if (sig.kind !== "func" || sig.results.length !== 1 || sig.results[0]!.kind !== "anyref") continue;
    const self = sig.params[0];
    if ((self?.kind !== "ref" && self?.kind !== "ref_null") || self.typeIdx !== target.self) continue;
    const mask = masks[index]!;
    const hidden = [...(mask & 1 ? ["anyref"] : []), ...(mask & 2 ? ["i32"] : []), ...(mask & 4 ? ["anyref"] : [])];
    if (
      sig.params.length !== 1 + target.arity + hidden.length ||
      sig.params.slice(1, 1 + target.arity).some((t) => t.kind !== "anyref") ||
      hidden.some((kind, i) => sig.params[1 + target.arity + i]!.kind !== kind)
    )
      continue;
    const plan: MethodPlan = plans.get(index) ?? {
      sig,
      arity: target.arity,
      demanded: new Set(),
      shape: helpers && predicateShape(mod, mod.functions[index]!.body, target.arity, helpers, isUndefined),
    };
    plans.set(index, plan);
    const variants = new Map<string, number>();
    const scopeProof = scopeTargets.has(id) && target.arity === 0 && base.fields.length === CLOSURE_CAPTURE_FIELD_BASE;
    let selected = scopeProof ? reserveCarrier(target.allocation, base) : undefined;
    for (const site of sites ?? []) {
      const position = physicalFunctionIndex(mod, site.funcIdx);
      const arity = dispatchers.get(position) ?? site.sharedMethodArity;
      if (arity === undefined || arity > target.arity) continue;
      const typeIdx = mod.functions[position]!.typeIdx;
      const fallback = entries[typeIdx]!.definition;
      const abi = fallback.kind === "sub" ? fallback.type : fallback;
      if (
        abi.kind !== "func" ||
        abi.params.length !== arity + 2 ||
        abi.params.some((p) => p.kind !== "anyref") ||
        abi.results.length !== 1 ||
        abi.results[0]!.kind !== "anyref" ||
        forcesMiss()
      )
        continue;
      const carrier = (selected ??= reserveCarrier(target.allocation, base));
      const candidates = calls.get(site) ?? [];
      const counter = counters?.reserve(site.callTargetProfile, target.unitId);
      candidates.push({
        target,
        index,
        mask,
        carrier,
        arity,
        dispatcher: site.funcIdx,
        typeIdx,
        abi,
        plan,
        // A shared wrapper would attribute every call to its first site.
        variants: counter === undefined ? variants : new Map(),
        counter,
      });
      calls.set(site, candidates);
    }
    if (selected) mark(allocation, selected, index);
  }
  const firstExtraType = nextType;
  const extraTags = callbackTraining ? new Set<Allocation>() : undefined;
  if (profiledTargets.size) {
    const unique = callbackTraining && uniqueCallbackSites(mod);
    for (const allocation of profiledAllocations) {
      if (replacements.has(allocation) || (unique && !unique.has(allocation))) continue;
      const index = physicalFunctionIndex(mod, allocation.sourceClosure!.target);
      const target = targets.get(index);
      if (
        !target?.unitId ||
        !profiledTargets.has(target.unitId) ||
        target.arity > 1 ||
        target.allocation !== allocation.type
      )
        continue;
      const def = entries[target.allocation]!.definition;
      const base = def.kind === "sub" ? def.type : def;
      if (base.kind !== "struct" || (def.kind === "sub" ? def.final : base.final || base.superTypeIdx === undefined))
        continue;
      mark(allocation, reserveCarrier(target.allocation, base), index);
      extraTags?.add(allocation);
    }
  }
  if (!replacements.size) return mod;
  // Canonicalized Wasm types can coincide even when their symbolic handles differ. No foreign carrier may
  // impersonate an emitted tag. All selected allocations with the same parent share one tag layout.
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  const originals = new Set(ids.slice(0, entries.length));
  if (ids.slice(entries.length, firstExtraType).some((id) => originals.has(id))) return mod;
  if (ids.slice(firstExtraType).some((id) => originals.has(id))) {
    // Drop optional probes as a group. No wrapper references a type added
    // after guarded planning. Preserve its counters and forced-miss choices.
    if (!extraTags) return mod;
    for (const allocation of extraTags) replacements.delete(allocation);
    if (!replacements.size) return mod;
    types.length -= nextType - firstExtraType;
    nextType = firstExtraType;
  }
  const capable = (shape?: PredicateShape) => shape?.result || shape?.truthOnly;
  // Only sites admitted to the authenticated tag guard participate. A
  // wrapper inherits the ability to get a truth result, not a JS result kind.
  if (helpers) {
    const waiting = new Map<MethodPlan, Set<number>>();
    const pending = new Set(plans.keys());
    for (const index of pending) {
      pending.delete(index);
      const plan = plans.get(index)!;
      if (capable(plan.shape)) continue;
      const shape = predicateShape(mod, mod.functions[index]!.body, plan.arity, helpers, isUndefined, (op) => {
        const callee = op && soleCall(op)?.plan;
        if (!callee) return false;
        if (capable(callee.shape)) return true;
        const callers = waiting.get(callee) ?? new Set<number>();
        callers.add(index);
        waiting.set(callee, callers);
        return false;
      });
      if (!shape?.truthOnly) continue;
      plan.shape = shape;
      for (const caller of waiting.get(plan) ?? []) pending.add(caller);
    }
  }
  const returning = new Map<NeutralInstr, { call: GuardedCall; inputs: readonly number[] }>();
  const methods = methodEntries(functions, resources.undefinedGlobal, (type) => {
    types.push(type);
    return nextType++;
  });
  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    if (!mayContain(ops, SITES)) return ops;
    const previous = cache.get(ops);
    if (previous) return previous;
    const out: NeutralInstr[] = [];
    cache.set(ops, out);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j]!;
      const replacement = replacements.get(op);
      const candidates = calls.get(op);
      const call = candidates?.[0];
      if (replacement) out.push(...replacement);
      else if (candidates && candidates.length > 1 && op.op === "call")
        out.push({ ...op, funcIdx: methods.resolveSeveral(candidates) });
      else if (call && op.op === "call") {
        const inputs = projectPredicateInputs(call.plan.shape, call.arity, out);
        const { funcIdx, consume } = methods.resolve(call, inputs, ops[j + 1]);
        const guarded = { ...op, funcIdx };
        out.push(guarded);
        if (consume) j++;
        else if (ops[j + 1]?.op === "return") returning.set(guarded, { call, inputs });
      } else out.push(rewriteChildren(op, rewrite));
    }
    return out;
  }
  const flow =
    helpers &&
    predicateFlow(mod, helpers, (op) => {
      const shape = soleCall(op)?.plan.shape;
      return !!(shape?.result || shape?.truthOnly);
    });
  // Flow can turn the only copy of a parameter into an immediate
  // ToBoolean. Refresh those inputs before choosing any caller ABI, even
  // for calls earlier in the module. Keep the return fixed point intact.
  if (flow && helpers) {
    for (const [i, fn] of mod.functions.entries()) {
      const sig = entries[fn.typeIdx]?.definition;
      if (sig?.kind !== "func") continue;
      const source = flow(fn, sig.params.length);
      functions[i] = source;
      const plan = plans.get(i);
      if (!plan || source === fn || !source.locals.some((local, j) => local.type.kind !== fn.locals[j]!.type.kind))
        continue;
      const inputs = predicateShape(mod, source.body, plan.arity, helpers);
      if (!inputs?.parameters.size) continue;
      const { parameters, needsBit, repeated } = inputs;
      if (plan.shape) plan.shape = { ...plan.shape, parameters, needsBit, repeated };
      else if (!capable(inputs)) plan.shape = inputs;
    }
  }
  for (const i of mod.functions.keys()) {
    const source = functions[i]!;
    functions[i] = withBody(source, rewrite(source.body));
  }
  // All direct edges have requested their input types, including any
  // forwarded calls resolved again below. A lone conditional use of another
  // parameter should keep its guarded ToBoolean at the original branch.
  for (const plan of plans.values()) {
    if (plan.shape && !plan.shape.repeated && plan.demanded.size)
      plan.shape = { ...plan.shape, parameters: plan.demanded };
  }
  const names = new Set(functions.map((fn) => fn.name));
  const sources = new Map([...plans].map(([i]) => [i, functions[i]!]));
  const pending = new Set(plans.keys());
  const emitted = new Set<number>();
  for (const i of pending) {
    pending.delete(i);
    const { entry, truthEntry, shape, sig } = plans.get(i)!;
    if (!shape) continue;
    const fn = sources.get(i)!;
    for (const [target, truthOnly] of [
      [entry, false],
      [truthEntry, true],
    ] as const) {
      if (target === undefined || emitted.has(target)) continue;
      emitted.add(target);
      const projected = movePredicate(fn, sig, shape, target, truthOnly, (op) => {
        if (!helpers || !truthOnly || !shape.forwarded || op.op !== "call") return;
        const edge = returning.get(op);
        if (!edge || !capable(edge.call.plan.shape)) return;
        const resolved = methods.resolve(edge.call, edge.inputs, { op: "call", funcIdx: helpers.check });
        if (!resolved.consume) return;
        pending.add(edge.call.index);
        return { ...op, funcIdx: resolved.funcIdx };
      });
      const name = freeName(names, fn.name + (truthOnly ? "__truth_bits" : "__bits"));
      if (!truthOnly) functions[i] = projected.adapter;
      functions[target] = { ...fn, name, exported: false, typeIdx: nextType++, body: projected.body };
      types.push(projected.type);
    }
  }
  const context = mod.invocationContext!;
  // (#8731) A guard ends in its target's call or in its dispatcher's: a tail call enters it as it enters that one.
  const invocationContext = { ...context, adapters: [...context.adapters, ...methods.finish(names)] };
  return { ...mod, ...counters?.storage, types, functions, invocationContext };
}

const get = (l: number): PlainInstr => ({ op: "local.get", index: l });

/** Call the target from a wrapper and return: with the same closure environment, this, actual argument count and omitted
 * values as the value-only arm of the native dispatcher. Extra or converted operands stay generic. */
function enterMethod(
  { target, mask, arity, counter }: GuardedCall,
  undefinedGlobal: number,
  typed: TypedEntry | undefined,
): NeutralInstr[] {
  const fast: NeutralInstr[] = [get(1), { op: "object.as", type: target.self }];
  for (let i = 0; i < target.arity; i++) {
    if (!typed?.parameters.has(i + 1)) fast.push(i < arity ? get(i + 2) : { op: "global.get", index: undefinedGlobal });
    else if (typed.inputs.includes(i + 1)) fast.push(get(i + 2));
    else if (i < arity) fast.push(get(i + 2), { op: "call", funcIdx: typed.check });
    else fast.push({ op: "i32.const", value: 0 });
  }

  if (mask & 1) fast.push(get(0));
  if (mask & 2) fast.push({ op: "i32.const", value: arity });
  if (mask & 4) fast.push({ op: "object.null", type: COMPARABLE_OBJECT });
  if (counter !== undefined)
    fast.push(
      { op: "global.get", index: counter },
      { op: "i64.const", value: 1n },
      { op: "i64.add" },
      { op: "global.set", index: counter },
    );
  fast.push({ op: "call", funcIdx: typed?.entry ?? target.handle });
  if (typed?.result && !typed.consume) fast.push({ op: "call", funcIdx: typed.box });
  fast.push({ op: "return" });
  return fast;
}

function methodWrapper(
  call: GuardedCall,
  typeIdx: number,
  undefinedGlobal: number,
  typed: TypedEntry | undefined,
): WasmFunction<NeutralInstr> {
  const { index, carrier, arity, dispatcher } = call;
  return {
    name:
      "__guarded_method_" +
      index +
      "_" +
      arity +
      (typed?.consume ? "__truth" : "") +
      (typed?.inputs.length ? "__input" : ""),
    typeIdx,
    exported: false,
    locals: [],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(1),
          { op: "object.is", type: carrier.type },
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 },
          get(1),
          { op: "object.as", type: carrier.type },
          { op: "record.get", type: carrier.type, field: carrier.field },
          { op: "i32.const", value: index },
          { op: "i32.ne" },
          { op: "br_if", depth: 0 },
          ...enterMethod(call, undefinedGlobal, typed),
        ],
      },
      ...Array.from({ length: arity + 2 }, (_, i) =>
        typed?.inputs.includes(i - 1) ? [get(i), { op: "call" as const, funcIdx: typed.box }] : [get(i)],
      ).flat(),
      { op: "call", funcIdx: dispatcher },
      ...(typed?.consume ? [{ op: "call" as const, funcIdx: typed.check }] : []),
    ],
  };
}
