// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { descriptorUse, readOwnLayout } from "./own-layout-read.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { specializeModuleFields } from "./module-field-reads.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { inheritedPair, preservesPair, readInheritedPair } from "./inherited-layout-pair.js";
import { type HelperLookup, helperLayout } from "./receiver-helper-lookup.js";
import { type HelperSites, receiverHelperSites, savedReceiver } from "./receiver-helper-sites.js";
import {
  createReceiverLayoutBodies,
  type NativeReceiverSlots,
  type ReceiverReadTargets,
} from "./receiver-layout-bodies.js";
import { trailingFieldTests } from "./chained-field-tests.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { planReceiverWrites } from "./receiver-writes.js";

import { planGroups } from "./bound-groups.js";
import { cursorMethodTags } from "./cursor-method-tags.js";
import { methodGroup } from "./method-region.js";

// Bound the per-object vector, and skip runtime support for just a handful of reads.
const MAX_KEYS = 384;
const MIN_READS = 8;
type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
type Bodies = ReturnType<typeof createReceiverLayoutBodies>;

interface Method {
  receiver: number | undefined;
  // A call instruction can be shared by sequences with different operands. Identify the
  // complete read by its instruction array and offset, never just by call identity.
  reads: WeakMap<NeutralInstr[], Map<number, number>>;
}

// Limit argument specialization to repeated roots of chains. A plain leaf can
// instead share a compact shape check or feed a typed consumer directly.
function usedAsBase(
  ops: NeutralInstr[],
  i: number,
  mod: PhysicalModuleStorage<NeutralInstr>,
  targets: ReceiverReadTargets,
): boolean {
  const save = ops[i + 1],
    next = ops[i + 2],
    call = ops[i + 5];
  return (
    save?.op === "local.set" &&
    next?.op === "local.get" &&
    next.index === save.index &&
    ops[i + 3]?.op === "global.get" &&
    ops[i + 4]?.op === "i32.const" &&
    call?.op === "call" &&
    physicalFunctionIndex(mod, call.funcIdx) === targets.fused
  );
}

function collectMethod(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
  fn: WasmFunction<NeutralInstr>,
  params: readonly ValType[],
  frequencies: Map<number, number>,
): Method | undefined {
  const receiverLocal = savedReceiver(mod, slots, fn);
  if (receiverLocal === undefined && !params.some((p) => p.kind === "anyref")) return;
  const seen = new WeakSet<NeutralInstr[]>();
  const reads = new WeakMap<NeutralInstr[], Map<number, number>>();
  const candidates: { ops: NeutralInstr[]; start: number; base: number; key: number }[] = [];
  const counts = new Map<number, Map<number, number>>();
  const assigned = new Set<number>();
  let writes = 0;
  function scan(ops: NeutralInstr[]): void {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.set" || op.op === "local.tee") {
        if (op.index === receiverLocal) writes++;
        if (op.index < params.length) assigned.add(op.index);
      }
      walkChildren(op, scan);
      if (op.op !== "call") continue;
      const base = ops[i - 3],
        key = ops[i - 2],
        third = ops[i - 1];
      if (base?.op !== "local.get" || key?.op !== "global.get") continue;
      if (base.index !== receiverLocal && params[base.index]?.kind !== "anyref") continue;
      // The fused call carries diagnostics. Ordinary Get carries the receiver
      // used by an accessor, which must be the same value as the lookup base.
      const target = physicalFunctionIndex(mod, op.funcIdx);
      if (target === targets.get) {
        if (third?.op !== "local.get" || third.index !== base.index) continue;
      } else if (target !== targets.fused || third?.op !== "i32.const") continue;
      if (!literalPropertyKey(mod.globals[key.index], slots.hashedString)) continue;
      if (base.index !== receiverLocal && !usedAsBase(ops, i, mod, targets)) continue;
      candidates.push({ ops, start: i - 3, base: base.index, key: key.index });
      if (base.index !== receiverLocal) {
        let keys = counts.get(base.index);
        if (!keys) counts.set(base.index, (keys = new Map()));
        keys.set(key.index, (keys.get(key.index) ?? 0) + 1);
      }
    }
  }
  scan(fn.body);
  let eligible = false;
  for (const { ops, start, base, key } of candidates) {
    if (base === receiverLocal) {
      if (writes !== 1) continue;
      frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
    } else if (assigned.has(base) || (counts.get(base)?.get(key) ?? 0) < 2) continue;
    // Arguments borrow existing method slots only. They never grow or displace the layout.
    let sites = reads.get(ops);
    if (!sites) reads.set(ops, (sites = new Map()));
    sites.set(start, key);
    eligible = true;
  }
  if (eligible) return { receiver: receiverLocal, reads };
}

function structuralWrite(
  op: NeutralInstr,
  slots: NativeReceiverSlots,
): op is Extract<NeutralInstr, { op: "record.set" }> {
  return (
    op.op === "record.set" &&
    op.type === slots.object &&
    (op.field === OBJECT_FIELD.count || op.field === OBJECT_FIELD.proto || op.field === OBJECT_FIELD.flags)
  );
}

/** Grow rehashes the same live entries. Insert and the fresh-record initializers publish
 * additions via count. Deletion tombstones the old cell, and accessor conversion clears
 * its value in place. A new owner that can detach a cell needs a proof. */
function structuralWriters(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
): Set<number> | undefined {
  const allowed = new Set([slots.insert, slots.grow, ...slots.initializers]);
  const writers = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    let unknown = false;
    walkInstructionDag(fn.body, (op) => {
      if (structuralWrite(op, slots)) writers.add(i);
      if (
        (op.op === "global.set" && op.index === slots.state && i !== slots.initialize) ||
        (op.op === "record.set" && op.type === slots.object && op.field === OBJECT_FIELD.props && i !== slots.grow) ||
        (op.op === "sequence.set" && op.type === slots.propMap && !allowed.has(i)) ||
        (op.op === "sequence.fill" && op.type === slots.propMap) ||
        (op.op === "sequence.copy" && op.to === slots.propMap)
      )
        unknown = true;
    });
    if (unknown) return;
  }
  return writers;
}

function rewriteFunction(
  fn: WasmFunction<NeutralInstr>,
  params: number,
  fields: readonly { type: ValType }[],
  slots: NativeReceiverSlots,
  bodies: Bodies,
  children: Children,
  indices: ReadonlyMap<number, number>,
  lookup: HelperLookup,
  helper: HelperSites | undefined,
  chain: ReturnType<typeof trailingFieldTests>,
  method?: Method,
  tags?: ReturnType<typeof cursorMethodTags>,
  index?: number,
  witness?: number,
): WasmFunction<NeutralInstr> {
  const locals = [...fn.locals];
  const local = (type: ValType) => params + locals.push({ name: "rv" + locals.length, type }) - 1;
  const layouts = new Map<number, number>();
  let readValue: number | undefined, pairView: number | undefined;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
    const existing = memo.get(ops);
    if (existing) return existing;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    const sites = method?.reads.get(ops);
    const probes = helper?.get(ops);
    let view: number | undefined, cell: number | undefined, owner: number | undefined;
    let previous: ReturnType<typeof inheritedPair>;
    const sameValue = (op: Extract<NeutralInstr, { op: "call" }>) =>
      slots.cursor !== undefined && physicalFunctionIndex(bodies.module, op.funcIdx) === slots.cursor.sameValue;
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (
        owner !== undefined &&
        (((op.op === "local.tee" || op.op === "local.set") && op.index === owner) ||
          op.op === "block" ||
          op.op === "loop" ||
          op.op === "if" ||
          op.op === "try_table")
      )
        owner = undefined;
      const key = sites?.get(i);
      const slot = key === undefined ? undefined : indices.get(key);
      const probe = probes?.get(i);
      const pair = probe && helper && inheritedPair(ops, i, helper, slots.object);
      if (previous && !pair && !preservesPair(op, previous, sameValue)) previous = undefined;
      if (pair) {
        owner = undefined;
        if (tags && index !== undefined && witness !== undefined && helper) {
          pairView ??= local({ kind: "ref_null", typeIdx: slots.propMap });
          const temp = params + locals.length;
          const region = methodGroup(
            ops,
            i,
            helper,
            slots,
            lookup,
            tags,
            index,
            witness,
            pairView,
            temp,
            bodies.module,
            locals,
            rewrite,
          );
          if (region) {
            local({ kind: "anyref" });
            local({ kind: "i32" });
            witness = undefined;
            previous = undefined;
            out.push(region.op);
            i += region.count - 1;
            continue;
          }
        }
        const reuse = previous?.owner === pair.owner && previous.parent === pair.parent;
        previous = pair;
        pairView ??= local({ kind: "ref_null", typeIdx: slots.propMap });
        // The pair leaves its selected cell in a local. Attach the adjacent
        // descriptor use to the same guard, retaining both original slow exits.
        const use = descriptorUse(
          [{ op: "local.set", index: pair.cell }, ...ops.slice(i + 7, i + 17)],
          0,
          slots.propEntry,
        );
        out.push(readInheritedPair(pair, slots, lookup, pairView, rewrite, reuse, use));
        i += use ? 16 : 6;
      } else if (probe) {
        previous = undefined;
        // Preserve the actual base, its null check, and the evaluated key. Replace only the callee.
        const fallback: NeutralInstr[] = [op, ops[i + 1]!, ops[i + 2]!, ...lookup.resolve(probe)];
        if (probe.proven && probe.owner === undefined && op.op === "local.get") {
          const reuse = owner === op.index;
          owner = op.index;
          view ??= local({ kind: "ref_null", typeIdx: slots.propMap });
          cell ??= local({ kind: "ref_null", typeIdx: slots.propEntry });
          const use = descriptorUse(ops, i + 4, slots.propEntry);
          out.push(readOwnLayout(op, slots, lookup, lookup.slotOf(probe), view, cell, reuse, fallback, use));
          if (use) {
            if (use.save.index === owner) owner = undefined;
            i += 14;
            continue;
          }
        } else out.push(...fallback);
        i += 3;
      } else if (slot !== undefined && op.op === "local.get") {
        previous = undefined;
        let layout = layouts.get(op.index);
        if (layout === undefined) {
          layout = local({ kind: "ref_null", typeIdx: slots.propMap });
          layouts.set(op.index, layout);
        }
        if (ops === fn.body && i === chain?.start) out.push(chain.guard(layout, slot, params + locals.length, locals));
        readValue ??= local({ kind: "anyref" });
        out.push(...bodies.read({ op: "local.get", index: layout }, readValue, op, ops[i + 1]!, ops[i + 2]!, slot));
        i += 3;
      } else if (structuralWrite(op, slots)) {
        // Preserve the evaluated operands and invalidate the vector itself. A caller
        // paused inside a nested call may already have the same vector in a local.
        const value = local(fields[op.field]!.type);
        const base = local({ kind: "ref_null", typeIdx: slots.object });
        out.push(
          { op: "local.set", index: value },
          { op: "local.tee", index: base },
          { op: "call", funcIdx: bodies.retire },
          { op: "local.get", index: base },
          { op: "local.get", index: value },
          op,
        );
      } else out.push(children(op, rewrite));
    }
    return out;
  };
  const body = rewrite(fn.body);
  if (!helper && locals.length === fn.locals.length) return fn;
  // The method receiver is available after its three-op prologue. Arguments are live at entry.
  for (const [owner, layout] of layouts) {
    body.splice(method?.receiver === undefined ? 0 : 3, 0, ...bodies.view(owner, layout));
  }
  return { ...fn, body, locals };
}

/** Only the closed GC projection reaches this pass. No host code can obtain a descriptor
 * or supply a forged subtype. Bail out if structural type equivalence breaks that privacy. */
export function specializeReceiverReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
  children: Children,
) {
  const types = indexPhysicalTypes(mod.types).entries;
  const object = types[slots.object]?.definition;
  const allocation = mod.functions[slots.createWithPrototype]?.body.at(-1);
  if (
    object?.kind !== "struct" ||
    object.superTypeIdx !== -1 ||
    object.final ||
    allocation?.op !== "record.new" ||
    allocation.type !== slots.object
  )
    return;
  const frequencies = new Map<number, number>();
  const methods = new Map<number, Method>();
  for (const [i, fn] of mod.functions.entries()) {
    const type = types[fn.typeIdx]?.definition;
    if (type?.kind !== "func") continue;
    const method = collectMethod(mod, slots, targets, fn, type.params, frequencies);
    if (method) methods.set(i, method);
  }
  if ([...frequencies.values()].reduce((a, b) => a + b, 0) < MIN_READS) return;
  const writers = structuralWriters(mod, slots);
  if (!writers || writers.has(slots.createWithPrototype)) return;
  const indices = new Map(
    [...frequencies]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_KEYS)
      .map(([key], i) => [key, i]),
  );
  const tail = helperLayout(indices.size);
  const helpers = receiverHelperSites(mod, slots, indices, tail.reserve);
  const writes = targets.fused === undefined ? undefined : planReceiverWrites(mod, slots, indices, tail.reserve);
  const groups = planGroups(mod, slots, tail, indices);
  const tags = cursorMethodTags(mod, slots);
  const markers = new Map<number, number>();
  if (tags)
    for (const id of slots.cursor!.functions) if (helpers.has(id)) markers.set(id, tail.reserve(-1 - id, false));
  const bodies = createReceiverLayoutBodies(mod, slots, targets, tail.size(), object, types.length);
  const lookup = tail.emit(bodies.module, slots, types.length, object.fields.length);
  const ids = canonicalTypes(bodies.module.types, new Map(), { id: 0 });
  for (const i of [slots.object, slots.propMap, slots.propEntry, types.length]) {
    if (ids.indexOf(ids[i]!) !== ids.lastIndexOf(ids[i]!)) return;
  }
  for (const i of new Set([...methods.keys(), ...writers, ...helpers.keys()])) {
    const fn = mod.functions[i]!;
    const signature = types[fn.typeIdx]?.definition;
    if (signature?.kind !== "func") return;
    const method = methods.get(i);
    const chain =
      signature.results.length === 1
        ? trailingFieldTests(mod, types, slots, targets.fused, fn.body, method?.reads.get(fn.body))
        : undefined;
    bodies.module.functions[i] = rewriteFunction(
      fn,
      signature.params.length,
      object.fields,
      slots,
      bodies,
      children,
      indices,
      lookup,
      helpers.get(i),
      chain,
      method,
      tags,
      i,
      markers.get(i),
    );
  }
  return {
    module: bodies.module,
    argumentsLayout: {
      receiverType: types.length,
      field: object.fields.length,
      misses: mod.globals.length + 1,
      receiver: slots.receiver,
      propMap: slots.propMap,
    },
    bindFields: (complete: M) => {
      if (targets.fused === undefined) return complete;
      // Compact allocation selection must see the original constructor Set calls.
      const bound = specializeModuleFields(complete, slots, targets.fused, children, bodies);
      const written = writes ? writes(bound, types.length, lookup.direct, children) : bound;
      return groups ? groups(written, lookup) : written;
    },
  };
}
