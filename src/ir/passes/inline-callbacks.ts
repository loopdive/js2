// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9805) A fresh function passed through a small helper still names its exact body.
 * Copy the helper at that site, then the leaf at its original point of invocation.
 * A failed copy always leaves the ordinary dispatcher and all its operands intact. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { functionContents } from "../analysis/function-contents.js";
import { ofCallee } from "../analysis/known-callers.js";
import {
  dispatchedCall,
  literalOf,
  takesArgumentsOf,
  takesGeneralValues,
  throughCarriers,
  type ValueCall,
} from "../analysis/value-calls.js";
import { suspendsFunction } from "../core/node-questions.js";
import {
  directUses,
  mapArray,
  type AllocSiteId,
  type IrFunction,
  type IrInstrCall,
  type IrInstrClosureNew,
  type IrValueId,
} from "../core/nodes.js";
import { closureSignatureEquals } from "../core/types.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { inlineBody, replaceCalls, type InlineBody } from "./inline-small.js";

type Units = ReadonlyMap<IrFunction["unitId"], IrFunction>;
type Leaf = { creation: IrInstrClosureNew; body: InlineBody };

/** No entry protocol and no captured state. */
function leafBody(fn: IrFunction): InlineBody | undefined {
  const sub = fn.closureSubtype;
  if (!takesGeneralValues(fn) || sub!.captureFieldTypes.length || sub!.hostOneShot || sub!.domCallbackAuthority) return;
  if (fn.slots?.length) return;
  const body = inlineBody({ ...fn, closureSubtype: undefined }, 1, 8);
  const self = fn.params[0]!.value;
  if (!body || body.returnValue === undefined || body.returnValue === self || body.size > 8) return;
  for (const i of body.instrs) {
    if (directUses(i).includes(self)) return;
    if (
      i.kind === "const" ||
      i.kind === "string.const" ||
      i.kind === "coerce.to_externref" ||
      i.kind === "binary" ||
      i.kind === "unary" ||
      i.kind === "string.len"
    )
      continue;
    if (i.kind !== "intrinsic" || !["js.value.undefined", "js.boolean.box", "js.number.box"].includes(i.id)) return;
  }
  return body;
}

/** The leaf among `leaves` that `call` runs. */
function leafOf(call: ValueCall | undefined, leaves: ReadonlyMap<IrValueId, Leaf>): Leaf | undefined {
  const leaf = call && leaves.get(call.callee);
  return leaf && takesArgumentsOf(call, leaf.creation) ? leaf : undefined;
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
  const edges: { call: ValueCall; index: number }[] = [];
  for (const call of functionContents(fn).ofKind("call")) {
    if (call.target.binding.kind === "unit") return;
    const dispatched = dispatchedCall(call);
    const index = dispatched && params.get(dispatched.callee);
    if (index !== undefined) edges.push({ call: dispatched!, index });
  }
  if (edges.length) return { body, edges };
}

type CopyPlan = { body: InlineBody; creation?: IrInstrClosureNew };

function copySites(
  fn: IrFunction,
  units: Units,
  registry: AllocSiteRegistry,
  replaced: IrInstrCall[],
  selected: Map<IrInstrCall, CopyPlan>,
) {
  if (!selected.size) return fn;
  const direct = (call: IrInstrCall): IrInstrCall | undefined => {
    const creation = selected.get(call)?.creation;
    if (!creation) return;
    return {
      ...call,
      target: creation.liftedFunc,
      args: [creation.result!, ...dispatchedCall(call)!.args.slice(0, creation.signature.params.length)],
    };
  };
  return replaceCalls(fn, units, (call) => selected.get(call)?.body, replaced, registry, direct);
}

function localLeaves(fn: IrFunction, units: Units, bodies: Map<IrFunction, InlineBody | undefined>) {
  const leaves = new Map<IrValueId, Leaf>();
  for (const creation of functionContents(fn).ofKind("closure.new")) {
    const target = literalOf(creation, units);
    if (
      !target ||
      creation.alloc === undefined ||
      creation.captures.length ||
      creation.captureFieldTypes.length ||
      creation.resultType?.kind !== "closure" ||
      !closureSignatureEquals(creation.resultType.signature, creation.signature)
    )
      continue;
    if (!bodies.has(target)) bodies.set(target, leafBody(target));
    const body = bodies.get(target);
    if (body) leaves.set(creation.result!, { creation, body });
  }
  return leaves.size ? throughCarriers(fn, leaves) : undefined;
}

/** `callbacks` are the closures that may have lost their last use before. */
export function localCallbacks(
  functions: readonly IrFunction[],
  registry: AllocSiteRegistry,
  callbacks = new Set<AllocSiteId>(),
) {
  const units = new Map(functions.map((fn) => [fn.unitId, fn]));
  const candidates = new Map<IrFunction, ReturnType<typeof forwardingBody>>();
  const bodies = new Map<IrFunction, InlineBody | undefined>();
  const replaced: IrInstrCall[] = [];
  const copied = mapArray(functions, (fn) => {
    if (suspendsFunction(fn)) return fn;
    const leaves = localLeaves(fn, units, bodies);
    if (!leaves || hasCountedStringAppend(fn)) return fn;
    let remaining = 64;
    // Reserve room for existing calls, then for every known edge of each helper.
    let reserved = 0;
    for (const call of functionContents(fn).ofKind("call")) {
      reserved += leafOf(dispatchedCall(call), leaves)?.body.size ?? 0;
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
        const leaf = leaves.get(call.args[edge.index]!);
        if (!leaf || !takesArgumentsOf(edge.call, leaf.creation)) continue;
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
      const leaf = leafOf(dispatchedCall(call), allLeaves);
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
