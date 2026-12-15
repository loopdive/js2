// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { specializeModuleFields } from "./module-field-reads.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { helperLayout } from "./receiver-helper-lookup.js";
import { type HelperSites, receiverHelperSites } from "./receiver-helper-sites.js";
import {
  createReceiverLayoutBodies,
  type NativeReceiverSlots,
  type ReceiverReadTargets,
} from "./receiver-layout-bodies.js";
import { literalPropertyKey } from "./literal-property-key.js";

// Bound the per-object vector, and don't add runtime support for just a handful of reads.
const MAX_KEYS = 384;
const MIN_READS = 8;
type Children = (op: Instr, visit: (ops: Instr[]) => Instr[]) => Instr;
type Bodies = ReturnType<typeof createReceiverLayoutBodies>;

interface Method {
  receiver: number;
  // A call instruction can be shared by sequences with different operands. Identify the
  // complete read by its instruction array and offset, never just by call identity.
  reads: WeakMap<Instr[], Map<number, number>>;
}

function collectMethod(
  mod: PhysicalModuleStorage,
  slots: NativeReceiverSlots,
  targets: ReceiverReadTargets,
  fn: WasmFunction,
  frequencies: Map<number, number>,
): Method | undefined {
  const [arg, receiver, save] = fn.body;
  if (
    arg?.op !== "local.get" ||
    receiver?.op !== "call" ||
    physicalFunctionIndex(mod, receiver.funcIdx) !== slots.receiver ||
    save?.op !== "local.set"
  )
    return;
  const receiverLocal = save.index;
  const seen = new WeakSet<Instr[]>();
  const reads = new WeakMap<Instr[], Map<number, number>>();
  const keys: number[] = [];
  let writes = 0;
  function scan(ops: Instr[]): void {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if ((op.op === "local.set" || op.op === "local.tee") && op.index === receiverLocal) writes++;
      walkChildren(op, scan);
      if (op.op !== "call") continue;
      const base = ops[i - 3],
        key = ops[i - 2],
        third = ops[i - 1];
      if (base?.op !== "local.get" || base.index !== receiverLocal || key?.op !== "global.get") continue;
      // The fused call carries diagnostics. Ordinary Get carries the receiver
      // used by an accessor, which must be the same value as the lookup base.
      const target = physicalFunctionIndex(mod, op.funcIdx);
      if (target === targets.get) {
        if (third?.op !== "local.get" || third.index !== receiverLocal) continue;
      } else if (target !== targets.fused || third?.op !== "i32.const") continue;
      if (!literalPropertyKey(mod.globals[key.index], slots.hashedString)) continue;
      let sites = reads.get(ops);
      if (!sites) reads.set(ops, (sites = new Map()));
      sites.set(i - 3, key.index);
      keys.push(key.index);
    }
  }
  scan(fn.body);
  if (writes !== 1 || !keys.length) return;
  for (const key of keys) frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
  return { receiver: receiverLocal, reads };
}

function structuralWrite(op: Instr, slots: NativeReceiverSlots): op is Extract<Instr, { op: "struct.set" }> {
  return (
    op.op === "struct.set" &&
    op.typeIdx === slots.object &&
    (op.fieldIdx === OBJECT_FIELD.count || op.fieldIdx === OBJECT_FIELD.proto || op.fieldIdx === OBJECT_FIELD.flags)
  );
}

/** Grow rehashes the same live entries. Insert and the fresh-record initializers publish
 * additions via count. Deletion tombstones the old cell, and accessor conversion clears
 * its value in place. A new owner that can detach a cell needs a proof. */
function structuralWriters(mod: PhysicalModuleStorage, slots: NativeReceiverSlots): Set<number> | undefined {
  const allowed = new Set([slots.insert, slots.grow, ...slots.initializers]);
  const writers = new Set<number>();
  for (const [i, fn] of mod.functions.entries()) {
    let unknown = false;
    walkInstructionDag(fn.body, (op) => {
      if (structuralWrite(op, slots)) writers.add(i);
      if (
        (op.op === "global.set" && op.index === slots.state && i !== slots.initialize) ||
        (op.op === "struct.set" &&
          op.typeIdx === slots.object &&
          op.fieldIdx === OBJECT_FIELD.props &&
          i !== slots.grow) ||
        (op.op === "array.set" && op.typeIdx === slots.propMap && !allowed.has(i)) ||
        (op.op === "array.fill" && op.typeIdx === slots.propMap) ||
        (op.op === "array.copy" && op.dstTypeIdx === slots.propMap)
      )
        unknown = true;
    });
    if (unknown) return;
  }
  return writers;
}

function rewriteFunction(
  fn: WasmFunction,
  params: number,
  fields: readonly { type: ValType }[],
  slots: NativeReceiverSlots,
  bodies: Bodies,
  children: Children,
  indices: ReadonlyMap<number, number>,
  lookup: (probe: { key: number; owner?: number }) => Instr[],
  helper: HelperSites | undefined,
  method?: Method,
): WasmFunction {
  const locals = [...fn.locals];
  const local = (type: ValType) => params + locals.push({ name: "rv" + locals.length, type }) - 1;
  let layout: number | undefined, readValue: number | undefined;
  const memo = new WeakMap<Instr[], Instr[]>();
  const rewrite = (ops: Instr[]): Instr[] => {
    const existing = memo.get(ops);
    if (existing) return existing;
    const out: Instr[] = [];
    memo.set(ops, out);
    const sites = method?.reads.get(ops);
    const probes = helper?.get(ops);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      const key = sites?.get(i);
      const slot = key === undefined ? undefined : indices.get(key);
      const probe = probes?.get(i);
      if (probe) {
        // Preserve the actual base, its null check, and the evaluated key. Replace only the callee.
        out.push(op, ops[i + 1]!, ops[i + 2]!, ...lookup(probe));
        i += 3;
      } else if (slot !== undefined) {
        layout ??= local({ kind: "ref_null", typeIdx: slots.propMap });
        readValue ??= local({ kind: "anyref" });
        out.push(...bodies.read({ op: "local.get", index: layout }, readValue, op, ops[i + 1]!, ops[i + 2]!, slot));
        i += 3;
      } else if (structuralWrite(op, slots)) {
        // Preserve the evaluated operands and invalidate the vector itself. A caller
        // paused inside a nested call may already have the same vector in a local.
        const value = local(fields[op.fieldIdx]!.type);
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
  if (layout !== undefined && method) body.splice(3, 0, ...bodies.view(method.receiver, layout));
  return { ...fn, body, locals };
}

/** Only the closed GC projection reaches this pass. No host code can obtain a descriptor
 * or supply a forged subtype. Bail out if structural type equivalence breaks that privacy. */
export function specializeReceiverReads<M extends PhysicalModuleStorage>(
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
    allocation?.op !== "struct.new" ||
    allocation.typeIdx !== slots.object
  )
    return;
  const frequencies = new Map<number, number>();
  const methods = new Map<number, Method>();
  for (const [i, fn] of mod.functions.entries()) {
    const method = collectMethod(mod, slots, targets, fn, frequencies);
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
      methods.get(i),
    );
  }
  return {
    module: bodies.module,
    bindFields: (complete: M) =>
      targets.fused === undefined ? complete : specializeModuleFields(complete, slots, targets.fused, children, bodies),
  };
}
