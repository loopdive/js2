// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9805) A fresh function passed through a small helper still names its exact body.
 * Copy the helper at that site, then the leaf at its original point of invocation.
 * A failed copy always leaves the ordinary dispatcher and all its operands intact. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { functionContents } from "../analysis/function-contents.js";
import { ofCallee } from "../analysis/known-callers.js";
import { closureMethodArity, readsCallFrame } from "../core/closure-invocation-callables.js";
import {
  calledIntrinsic,
  forEachBodyInstruction,
  isPlainCarrier,
  matchesLiftedSignature,
  suspendsFunction,
} from "../core/node-questions.js";
import {
  directUses,
  mapArray,
  type AllocSiteId,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrInstrClosureNew,
  type IrValueId,
} from "../core/nodes.js";
import { closureSignatureEquals } from "../core/types.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { inlineBody, inlineIntoFunction } from "./inline-small.js";

type Body = NonNullable<ReturnType<typeof inlineBody>>;
type Units = ReadonlyMap<IrFunction["unitId"], IrFunction>;
type Leaf = { creation: IrInstrClosureNew; body: Body };

function throughCarriers<T>(fn: IrFunction, values: Map<IrValueId, T>) {
  for (const copy of functionContents(fn).ofKind("coerce.to_externref")) {
    const source = values.get(copy.value);
    if (source !== undefined) values.set(copy.result!, source);
  }
  return values;
}

const COPY_BUDGET = 64;

/** A local construction may also need a lazy prototype read and direct calls.
 * A dispatcher-installed receiver, argument vector or new.target would belong
 * to the wrong invocation after the copy, even on a conditional path. */
function copyable(i: IrInstr, constructs: boolean): boolean {
  switch (i.kind) {
    case "const":
    case "string.const":
    case "coerce.to_externref":
    case "binary":
    case "unary":
    case "string.len":
      return true;
    case "intrinsic":
      return (
        !i.provider &&
        (["js.value.undefined", "js.boolean.box", "js.number.box"].includes(i.id) ||
          (constructs && i.id === "js.extern.is_undefined"))
      );
    case "call": {
      const symbol = calledIntrinsic(i);
      return constructs && (i.target.binding.kind === "unit" || (symbol !== undefined && !readsCallFrame(symbol)));
    }
    case "global.get":
    case "global.set":
    case "if":
    case "coerce.from_externref":
    case "class.get":
    case "class.set":
    case "class.new":
    case "string.concat":
      return constructs;
    default:
      return false;
  }
}

/** No entry protocol, arity adaptation or captured state. Every consumed argument
 * and the answer already have the dispatcher's carrier. */
function leafBody(fn: IrFunction): Body | undefined {
  const sub = fn.closureSubtype;
  if (
    sub?.parameters?.kind !== "fixed" ||
    !matchesLiftedSignature(fn, sub.signature) ||
    sub.parameters.publicLength !== (sub.signature.defaultParamStart ?? sub.parameters.count) ||
    sub.captureFieldTypes.length ||
    sub.hostOneShot ||
    sub.domCallbackAuthority ||
    fn.params.length !== sub.parameters.count + 1 ||
    !fn.params.slice(1).every((p) => isPlainCarrier(p.type)) ||
    !isPlainCarrier(fn.resultTypes[0]) ||
    fn.slots?.length
  )
    return;
  const constructs = fn.blocks[0]?.instrs.some((i) => i.kind === "class.new") ?? false;
  if (constructs && (fn.properTail || sub.signature.defaultParamStart !== undefined)) return;
  const limit = constructs ? COPY_BUDGET : 8;
  const body = inlineBody({ ...fn, closureSubtype: undefined }, 1, limit);
  const self = fn.params[0]!.value;
  if (!body || body.returnValue === undefined || body.returnValue === self || body.size > limit) return;
  let safe = true;
  forEachBodyInstruction(fn, (i) => {
    safe &&= !directUses(i).includes(self) && copyable(i, constructs);
  });
  return safe ? body : undefined;
}

function dispatch(call: IrInstrCall) {
  const symbol = calledIntrinsic(call);
  return symbol !== undefined && closureMethodArity(symbol) === call.args.length - 2 && isPlainCarrier(call.resultType);
}

function compatible(call: IrInstrCall, leaf: Leaf | undefined) {
  return leaf && call.args.length - 2 >= leaf.creation.signature.params.length ? leaf : undefined;
}

/** Collect callback edges once per unit, including a negative result for large helpers. */
function forwardingBody(fn: IrFunction) {
  if (fn.slots?.length) return;
  const body = inlineBody(fn, 2, 24);
  if (!body || body.hasLoop || body.size > 24 || hasCountedStringAppend(fn)) return;
  const params = throughCarriers(fn, new Map(fn.params.map(({ value }, i) => [value, i])));
  // Returning a supplied callback could expose an unbounded number of new
  // dispatches competing with the edges reserved below.
  if (body.returnValue !== undefined && params.has(body.returnValue)) return;
  const edges: { call: IrInstrCall; index: number }[] = [];
  for (const call of functionContents(fn).ofKind("call")) {
    if (call.target.binding.kind === "unit") return;
    if (!dispatch(call)) continue;
    const index = params.get(call.args[1]!);
    if (index !== undefined) edges.push({ call, index });
  }
  if (edges.length) return { body, edges };
}

type CopyPlan = { body: Body; creation?: IrInstrClosureNew };

function copySites(
  fn: IrFunction,
  units: Units,
  registry: AllocSiteRegistry,
  replaced: IrInstrCall[],
  selected: Map<IrInstrCall, CopyPlan>,
) {
  if (!selected.size) return fn;
  return inlineIntoFunction(
    fn,
    false,
    units,
    {
      direct: (call) => {
        const creation = selected.get(call)?.creation;
        if (!creation) return;
        return {
          ...call,
          target: creation.liftedFunc,
          args: [creation.result!, ...call.args.slice(2, 2 + creation.signature.params.length)],
        };
      },
      isHot: (call) => call.kind === "call" && selected.has(call),
      isRare: () => false,
      bodiesOf: (_, call) => {
        const plan = call.kind === "call" ? selected.get(call) : undefined;
        return plan ? [plan.body] : [];
      },
      foldOf: () => undefined,
    },
    replaced,
    registry,
  );
}

function localLeaves(fn: IrFunction, units: Units, bodies: Map<IrFunction, Body | undefined>) {
  const leaves = new Map<IrValueId, Leaf>();
  for (const creation of functionContents(fn).ofKind("closure.new")) {
    const binding = creation.liftedFunc.binding;
    const target = binding.kind === "unit" && units.get(binding.unitId);
    if (
      !target ||
      !target.closureSubtype ||
      creation.alloc === undefined ||
      creation.hostOneShot ||
      creation.domCallbackAuthority ||
      creation.captures.length ||
      creation.captureFieldTypes.length ||
      creation.resultType?.kind !== "closure" ||
      !closureSignatureEquals(creation.resultType.signature, creation.signature) ||
      !closureSignatureEquals(target.closureSubtype.signature, creation.signature)
    )
      continue;
    if (!bodies.has(target)) bodies.set(target, leafBody(target));
    const body = bodies.get(target);
    if (body) leaves.set(creation.result!, { creation, body });
  }
  return leaves.size ? throughCarriers(fn, leaves) : undefined;
}

export function localCallbacks(functions: readonly IrFunction[], registry: AllocSiteRegistry) {
  const units = new Map(functions.map((fn) => [fn.unitId, fn]));
  const candidates = new Map<IrFunction, ReturnType<typeof forwardingBody>>();
  const bodies = new Map<IrFunction, Body | undefined>();
  const replaced: IrInstrCall[] = [];
  const callbacks = new Set<AllocSiteId>();
  const copied = mapArray(functions, (fn) => {
    if (suspendsFunction(fn)) return fn;
    const leaves = localLeaves(fn, units, bodies);
    if (!leaves || hasCountedStringAppend(fn)) return fn;
    let remaining = COPY_BUDGET;
    // Reserve room for existing calls, then for every known edge of each helper.
    let reserved = 0;
    for (const call of functionContents(fn).ofKind("call")) {
      if (dispatch(call)) reserved += compatible(call, leaves.get(call.args[1]!))?.body.size ?? 0;
    }
    const helpers = new Map<IrInstrCall, CopyPlan>();
    for (const call of functionContents(fn).ofKind("call")) {
      if (remaining <= reserved) break;
      if (!call.args.some((x) => leaves.has(x))) continue;
      const target = ofCallee(units, call);
      if (!target || target === fn || target.params.length !== call.args.length) continue;
      if (!candidates.has(target)) candidates.set(target, forwardingBody(target));
      const helper = candidates.get(target);
      if (!helper) continue;
      let cost = 0,
        matched = false;
      for (const edge of helper.edges) {
        const leaf = compatible(edge.call, leaves.get(call.args[edge.index]!));
        if (!leaf) continue;
        matched = true;
        cost += leaf.body.size;
      }
      if (!matched || helper.body.size + cost + reserved > remaining) continue;
      helpers.set(call, { body: helper.body });
      remaining -= helper.body.size;
      reserved += cost;
    }
    const expanded = copySites(fn, units, registry, replaced, helpers);
    // A copy may contain additional local literals. Spend only unreserved
    // space on those, so earlier copies cannot crowd out later planned edges.
    const allLeaves = expanded === fn ? leaves : localLeaves(expanded, units, bodies)!;
    let spare = remaining - reserved;
    const selected = new Map<IrInstrCall, CopyPlan>();
    for (const call of functionContents(expanded).ofKind("call")) {
      if (!dispatch(call)) continue;
      const leaf = compatible(call, allLeaves.get(call.args[1]!));
      if (!leaf || leaf.body.size > remaining) continue;
      if (!leaves.has(leaf.creation.result!)) {
        if (leaf.body.size > spare) continue;
        spare -= leaf.body.size;
      }
      selected.set(call, leaf);
      callbacks.add(leaf.creation.alloc!);
      remaining -= leaf.body.size;
    }
    return copySites(expanded, units, registry, replaced, selected);
  });
  // Other callers can still copy the original helper until the whole module is done.
  for (const call of replaced) retireAllocsIn(call, registry);
  return { functions: copied, callbacks };
}
