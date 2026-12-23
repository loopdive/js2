// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { methodCandidates } from "../../../shared/contracts/method-candidates.js";
import { freeName } from "./function-names.js";
import { predicateFlow } from "./predicate-flow.js";
import { polymorphicMethod, type TagCarrier } from "./polymorphic-methods.js";
import { movePredicate, predicateShape, type PredicateShape } from "./predicate-entries.js";
import { canonicalTypes } from "./canonical-gc-types.js";

type Resources = NonNullable<InvocationContextSlots["sourceMethods"]>;
type Allocation = Extract<NeutralInstr, { op: "record.new" }>;

const privateTags = new WeakMap<NeutralInstr, TagCarrier & { tag: number }>();
export const privateMethodTag = (allocation: NeutralInstr) => privateTags.get(allocation);
type MethodTarget = Resources["targets"][number];

interface MethodPlan {
  shape?: PredicateShape;
  sig: FuncTypeDef;
  entry?: number;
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
  variants: Map<number, number>;
}

type TypedEntry = PredicateShape & { entry: number; consume: boolean; input: boolean };

/** The private body of a predicate, once some call has asked for it. */
const typedEntry = ({ shape, entry }: MethodPlan, consume: boolean, input: boolean): TypedEntry | undefined =>
  shape && entry !== undefined ? { ...shape, entry, consume, input } : undefined;

/** Reserve wrappers per target, arity and actual consumer. A shared instruction
 * can feed a branch at one occurrence and an escaping value at another. */
function methodEntries(
  functions: WasmFunction<NeutralInstr>[],
  undefinedGlobal: number,
  append: (t: FuncTypeDef) => number,
  sameCarrier: (a: TagCarrier, b: TagCarrier) => boolean,
) {
  const signatures = new Map<number, number>();
  const pending = new Map<number, () => WasmFunction<NeutralInstr>>();
  const polymorphic = new Map<string, number>();
  function resolve(call: GuardedCall, before?: NeutralInstr, next?: NeutralInstr) {
    const { plan, index, variants, arity, abi } = call;
    const { shape } = plan;
    // The final argument can stay unboxed without moving any operands. The
    // miss recreates the interned JS value for the ordinary dispatcher.
    const input = shape?.boxedInput(arity, before) ?? false;
    const consume = shape?.consumes(next) ?? false;
    const mode = Number(consume) + 2 * Number(input);
    const key = 4 * arity + mode;
    const old = variants.get(key);
    if (old !== undefined) return { funcIdx: old, input, consume };
    let typeIdx = call.typeIdx;
    if (mode) {
      const typeKey = 4 * typeIdx + mode;
      typeIdx =
        signatures.get(typeKey) ??
        append({
          kind: "func",
          params: input ? [...abi.params.slice(0, -1), { kind: "i32" }] : abi.params,
          results: consume ? [{ kind: "i32" }] : abi.results,
        });
      signatures.set(typeKey, typeIdx);
    }
    if (shape && plan.entry === undefined && (mode || shape.repeated || [...shape.parameters].some((i) => i > arity))) {
      plan.entry = functions.length;
      functions.push(functions[index]!);
    }
    // A later consumer may demand the private body. Resolve all guarded hits
    // together so a value consumer never needs to go through its public adapter.
    const funcIdx = functions.length;
    functions.push(functions[index]!);
    pending.set(funcIdx, () => methodWrapper(call, typeIdx, undefinedGlobal, typedEntry(plan, consume, input)));
    variants.set(key, funcIdx);
    return { funcIdx, input, consume };
  }
  /** One entry for every call with these candidates. They get and return JavaScript values. One test of the closure
   * serves them all, so a candidate with another layout stays with the dispatcher. */
  function resolveSeveral(calls: readonly GuardedCall[]) {
    const { arity, typeIdx, dispatcher, carrier } = calls[0]!;
    const targets = calls.map((call) => call.index).join("_");
    const key = targets + "/" + dispatcher;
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
        calls
          .filter((call) => sameCarrier(call.carrier, carrier))
          .map((call) => ({
            tag: call.index,
            enter: enterMethod(call, undefinedGlobal, typedEntry(call.plan, false, false)),
          })),
      ),
    );
    polymorphic.set(key, funcIdx);
    return funcIdx;
  }
  return {
    resolve,
    resolveSeveral,
    finish() {
      for (const [index, emit] of pending) functions[index] = emit();
      return [...pending.keys()];
    },
  };
}

/** Context lifting preserves the identity of closure allocations and calls. Collect
 * the exact sites during planning, including shared instruction sequences. */
export function guardedEntrySites(resources: Resources) {
  const allocations = new Map<string, Allocation | null>();
  const uses = new Map<string, Set<Extract<NeutralInstr, { op: "call" }>>>();
  function inspect(op: NeutralInstr) {
    if (op.op === "record.new" && op.sourceClosure?.method) {
      const id = op.sourceClosure.method;
      const previous = allocations.get(id);
      // A repeated visit to one site is harmless. Two distinct sites retire the hint.
      allocations.set(id, previous === undefined || previous === op ? op : null);
    }
    if (op.op === "call" && op.prototypeMethod) {
      for (const id of methodCandidates(op.prototypeMethod)) uses.set(id, (uses.get(id) ?? new Set()).add(op));
    }
  }
  return { resources, allocations, uses, inspect };
}

/** Only the closed GC projection reaches here, after the three ambient invocation slots have become explicit.
 * A private immutable tag identifies the lifted code. No JavaScript closure or receiver is rooted by a cache. */
export function guardSourceEntries<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: M,
  { resources, allocations, uses }: ReturnType<typeof guardedEntrySites>,
  masks: readonly number[],
  helpers?: InvocationContextSlots["booleanDemand"],
): M {
  if (!allocations.size || !uses.size) return mod;
  const targets = new Map(resources.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const dispatchers = new Map(resources.dispatchers.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types],
    functions = [...mod.functions];
  const tagged = new Map<number, TagCarrier>();
  const replacements = new Map<NeutralInstr, NeutralInstr[]>();
  const plans = new Map<number, MethodPlan>();
  const calls = new Map<NeutralInstr, GuardedCall[]>();
  let nextType = entries.length;
  for (const [id, allocation] of allocations) {
    const sites = uses.get(id);
    if (!sites || !allocation) continue;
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
      shape: helpers && predicateShape(mod, mod.functions[index]!.body, target.arity, helpers),
    };
    plans.set(index, plan);
    const variants = new Map<number, number>();
    for (const site of sites) {
      const position = physicalFunctionIndex(mod, site.funcIdx);
      const dispatcher = dispatchers.get(position);
      if (!dispatcher || dispatcher.arity > target.arity) continue;
      const typeIdx = mod.functions[position]!.typeIdx;
      const fallback = entries[typeIdx]!.definition;
      const abi = fallback.kind === "sub" ? fallback.type : fallback;
      if (
        abi.kind !== "func" ||
        abi.params.length !== dispatcher.arity + 2 ||
        abi.params.some((p) => p.kind !== "anyref") ||
        abi.results.length !== 1 ||
        abi.results[0]!.kind !== "anyref"
      )
        continue;
      let carrier = tagged.get(target.allocation);
      if (!carrier) {
        carrier = { type: nextType++, field: base.fields.length };
        types.push({
          kind: "sub",
          name: "__method_tag",
          superType: target.allocation,
          final: true,
          type: {
            kind: "struct",
            name: "__method_tag",
            fields: [...base.fields, { name: "__method", type: { kind: "i32" }, mutable: false }],
          },
        });
        tagged.set(target.allocation, carrier);
      }
      const candidates = calls.get(site) ?? [];
      candidates.push({
        target,
        index,
        mask,
        carrier,
        arity: dispatcher.arity,
        dispatcher: site.funcIdx,
        typeIdx,
        abi,
        plan,
        variants,
      });
      calls.set(site, candidates);
      const taggedAllocation = { ...allocation, type: carrier.type };
      privateTags.set(taggedAllocation, { ...carrier, tag: index });
      replacements.set(allocation, [{ op: "i32.const", value: index }, taggedAllocation]);
    }
  }
  if (!replacements.size) return mod;
  // Canonicalized Wasm types can coincide even when their symbolic handles differ. No foreign carrier may
  // impersonate an emitted tag. All selected allocations with the same parent share one tag layout.
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  const originals = new Set(ids.slice(0, entries.length));
  if (ids.slice(entries.length).some((id) => originals.has(id))) return mod;
  const methods = methodEntries(
    functions,
    resources.undefinedGlobal,
    (type) => {
      types.push(type);
      return nextType++;
    },
    (a, b) => ids[a.type] === ids[b.type],
  );
  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    const previous = cache.get(ops);
    if (previous) return previous;
    const out: NeutralInstr[] = [];
    cache.set(ops, out);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j]!;
      const replacement = replacements.get(op);
      const [call, ...others] = calls.get(op) ?? [];
      if (replacement) out.push(...replacement);
      else if (call && op.op === "call" && others.length)
        out.push({ ...op, funcIdx: methods.resolveSeveral([call, ...others]) });
      else if (call && op.op === "call") {
        const { funcIdx, consume, input } = methods.resolve(call, ops[j - 1], ops[j + 1]);
        if (input) {
          out.pop();
          out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
        }
        out.push({ ...op, funcIdx });
        if (consume) j++;
      } else out.push(rewriteChildren(op, rewrite));
    }
    return out;
  }
  const flow =
    helpers &&
    predicateFlow(mod, helpers, (op) => {
      const candidates = calls.get(op);
      return candidates?.length === 1 && !!candidates[0]!.plan.shape?.result;
    });
  for (const [i, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    const source = flow && sig?.kind === "func" ? flow(fn, sig.params.length) : fn;
    functions[i] = { ...source, body: rewrite(source.body) };
  }
  const guards = methods.finish();
  const names = new Set(functions.map((fn) => fn.name));
  for (const [i, { entry, shape, sig }] of plans) {
    if (entry === undefined || !shape) continue;
    const fn = functions[i]!;
    const projected = movePredicate(fn, sig, shape, entry);
    const name = freeName(names, `${fn.name}__bits`);
    functions[i] = projected.adapter;
    functions[entry] = { ...fn, name, exported: false, typeIdx: nextType++, body: projected.body };
    types.push(projected.type);
  }
  const context = mod.invocationContext!;
  // (#8731) A guard ends in its target's call or in its dispatcher's: a tail call enters it as it enters that one.
  const invocationContext = { ...context, adapters: [...context.adapters, ...guards] };
  return { ...mod, types, functions, invocationContext };
}

const get = (l: number): PlainInstr => ({ op: "local.get", index: l });

/** Call the target from a wrapper and return: with the same closure environment, this, actual argument count and omitted
 * values as the value-only arm of the native dispatcher. Extra or converted operands stay generic. */
function enterMethod(
  { target, mask, arity }: GuardedCall,
  undefinedGlobal: number,
  typed: TypedEntry | undefined,
): NeutralInstr[] {
  const fast: NeutralInstr[] = [get(1), { op: "object.as", type: target.self }];
  for (let i = 0; i < target.arity; i++) {
    if (!typed?.parameters.has(i + 1)) fast.push(i < arity ? get(i + 2) : { op: "global.get", index: undefinedGlobal });
    else if (typed.input && i === arity - 1) fast.push(get(i + 2));
    else if (i < arity) fast.push(get(i + 2), { op: "call", funcIdx: typed.check });
    else fast.push({ op: "i32.const", value: 0 });
  }

  if (mask & 1) fast.push(get(0));
  if (mask & 2) fast.push({ op: "i32.const", value: arity });
  if (mask & 4) fast.push({ op: "object.null", type: COMPARABLE_OBJECT });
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
      "__guarded_method_" + index + "_" + arity + (typed?.consume ? "__truth" : "") + (typed?.input ? "__input" : ""),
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
      ...Array.from({ length: arity + 2 }, (_, i) => get(i)),
      ...(typed?.input ? [{ op: "call" as const, funcIdx: typed.box }] : []),
      { op: "call", funcIdx: dispatcher },
      ...(typed?.consume ? [{ op: "call" as const, funcIdx: typed.check }] : []),
    ],
  };
}
