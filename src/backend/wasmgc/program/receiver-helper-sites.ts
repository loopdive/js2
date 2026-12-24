// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalPropertyKey } from "./literal-property-key.js";

export type HelperSites = WeakMap<NeutralInstr[], Map<number, { key: number; owner?: number; proven?: boolean }>>;
interface Probe {
  ops: NeutralInstr[];
  start: number;
  parameter: number;
  owner?: number;
}
interface Helper {
  arity: number;
  probes: Probe[];
  uncertain: Set<number>;
  keys: Map<number, number | null>;
}

/** Whether `op` binds the receiver of a strict or a sloppy method. */
export function bindsReceiver(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  op: NeutralInstr | undefined,
) {
  if (op?.op !== "call") return false;
  const target = physicalFunctionIndex(mod, op.funcIdx);
  return target === slots.receiver || target === slots.sloppyReceiver;
}

// The method prologue normalizes its receiver once. Reads must also prove
// the local is stable. A write checks the actual receiver at the store.
export function savedReceiver(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  fn: WasmFunction<NeutralInstr>,
) {
  const [arg, receiver, save] = fn.body;
  return arg?.op === "local.get" && bindsReceiver(mod, slots, receiver) && save?.op === "local.set"
    ? save.index
    : undefined;
}

export function inspectReceiverSites(
  fn: WasmFunction<NeutralInstr>,
  visit: (ops: NeutralInstr[], i: number, op: NeutralInstr) => void,
): void {
  const seen = new WeakSet<NeutralInstr[]>();
  function scan(ops: NeutralInstr[]): void {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      visit(ops, i, op);
      walkChildren(op, scan);
    }
  }
  scan(fn.body);
}

function collectProbes(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  fn: WasmFunction<NeutralInstr>,
  params: ValType[],
) {
  const probes: Probe[] = [];
  const parents = new Map<number, number>();
  const object = (local: number) => {
    const type = params[local] ?? fn.locals[local - params.length]?.type;
    return (type?.kind === "ref_null" || type?.kind === "ref") && type.typeIdx === slots.object;
  };
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op === "local.set") {
      const field = ops[i - 1],
        owner = ops[i - 2];
      if (
        field?.op === "record.get" &&
        field.type === slots.object &&
        field.field === OBJECT_FIELD.proto &&
        owner?.op === "local.get" &&
        object(owner.index)
      )
        parents.set(op.index, owner.index);
    }
    if (op.op !== "call" || ops[i - 2]?.op !== "object.non_null") return;
    const base = ops[i - 3],
      key = ops[i - 1];
    if (
      base?.op !== "local.get" ||
      !object(base.index) ||
      key?.op !== "local.get" ||
      params[key.index]?.kind !== "anyref" ||
      physicalFunctionIndex(mod, op.funcIdx) !== slots.findOwn
    )
      return;
    probes.push({ ops, start: i - 3, parameter: key.index, owner: parents.get(base.index) });
  });
  return probes;
}

// A unique syntactic write need not dominate a use. It only predicts a key worth guarding.
export function literalLocals(fn: WasmFunction<NeutralInstr>) {
  const locals = new Map<number, number | undefined>();
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op !== "local.set" && op.op !== "local.tee") return;
    const value = ops[i - 1];
    locals.set(op.index, !locals.has(op.index) && value?.op === "global.get" ? value.index : undefined);
  });
  return locals;
}

function observeCalls(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: WasmFunction<NeutralInstr>,
  helpers: Map<number, Helper>,
) {
  let locals: ReturnType<typeof literalLocals> | undefined;
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op === "function.value") {
      helpers.delete(physicalFunctionIndex(mod, op.function));
      return;
    }
    if (op.op !== "call" && op.op !== "return_call") return;
    const helper = helpers.get(physicalFunctionIndex(mod, op.funcIdx));
    if (!helper) return;
    // Decode only the suffix of unambiguous single-value pushes. An unknown
    // stack effect rules out this argument and all preceding ones.
    const args: (number | undefined)[] = [];
    let j = i;
    for (let k = helper.arity - 1; k >= 0; k--) {
      while (ops[j - 1]?.op === "local.tee") j--;
      const value = ops[--j];
      if (value?.op === "global.get") args[k] = value.index;
      else if (value?.op === "local.get") {
        helper.uncertain.add(k);
        if (helper.probes.some((p) => p.parameter === k)) args[k] = (locals ??= literalLocals(fn)).get(value.index);
      } else if (value?.op !== "i32.const" && value?.op !== "object.null") break;
    }
    for (const { parameter } of helper.probes) {
      const key = args[parameter],
        old = helper.keys.get(parameter);
      helper.keys.set(parameter, old === undefined || old === key ? (key ?? null) : null);
    }
  });
}

/** Only hints. The emitted consumer must check the actual key, receiver,
 * and (when applicable) the exact current prototype before using a descriptor. */
export function receiverHelperSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  indices: ReadonlyMap<number, number>,
  reserve?: (key: number, parent: boolean) => void,
): Map<number, HelperSites> {
  const sites = new Map<number, HelperSites>();
  if (mod.imports.length || !indices.size) return sites;
  const types = indexPhysicalTypes(mod.types).entries;
  const helpers = new Map<number, Helper>();
  for (const [i, fn] of mod.functions.entries()) {
    const sig = types[fn.typeIdx]?.definition;
    if (fn.exported || sig?.kind !== "func" || !sig.params.some((t) => t.kind === "anyref")) continue;
    const probes = collectProbes(mod, slots, fn, sig.params);
    if (probes.length >= 2) {
      const uncertain = new Set<number>();
      inspectReceiverSites(fn, (_ops, _i, op) => {
        if (op.op === "local.set" || op.op === "local.tee") uncertain.add(op.index);
      });
      helpers.set(i, { arity: sig.params.length, probes, keys: new Map(), uncertain });
    }
  }
  for (const { desc } of mod.exports) if (desc.kind === "func") helpers.delete(desc.index);
  for (const element of mod.elements)
    for (const h of element.funcIndices) helpers.delete(physicalFunctionIndex(mod, h));
  for (const h of mod.declaredFuncRefs) helpers.delete(physicalFunctionIndex(mod, h));
  for (const g of mod.globals) {
    for (const op of g.init) if (op.op === "function.value") helpers.delete(physicalFunctionIndex(mod, op.function));
  }
  if (!helpers.size) return sites;
  for (const fn of mod.functions) observeCalls(mod, fn, helpers);
  for (const [index, { probes, keys, uncertain }] of helpers) {
    const byArray: HelperSites = new WeakMap();
    for (const { ops, start, parameter, owner } of probes) {
      const key = keys.get(parameter);
      if (key == null || !indices.has(key)) continue;
      if (!literalPropertyKey(mod.globals[key], slots.hashedString)) continue;
      const matches = byArray.get(ops) ?? new Map();
      byArray.set(
        ops,
        matches.set(start, {
          key,
          ...(owner === undefined ? {} : { owner }),
          ...(!uncertain.has(parameter) ? { proven: true } : {}),
        }),
      );
      sites.set(index, byArray);
      reserve?.(key, owner !== undefined);
    }
  }
  return sites;
}
