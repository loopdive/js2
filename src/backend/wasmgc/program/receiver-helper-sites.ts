// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf } from "../../../wasm/physical/body-contents.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalPropertyKey } from "./literal-property-key.js";

export type HelperSites = WeakMap<NeutralInstr[], Map<number, { key: number; owner?: number; proven?: boolean }>> & {
  readonly provenKeys: ReadonlyMap<number, number>;
  readonly hasMethodPair?: boolean;
  readonly storeKey?: (ops: NeutralInstr[], at: number) => number | undefined;
};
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

// Match the registered receiver functions only: the strict one, or the sloppy one that a program without receiver
// layouts can have (`sloppy-receiver-prologue.ts`). Before context forwarding the strict one loads the current receiver
// with no argument; the explicit form takes one local. Neither ABI licenses substituting the argument for the call
// result.
export function receiverPrologue(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  types = indexPhysicalTypes(mod.types).entries,
) {
  const strict = slots.receiver;
  const fn = strict !== undefined && !mod.imports.length ? mod.functions[strict] : undefined;
  const sig = fn && types[fn.typeIdx]?.definition;
  if (
    sig?.kind !== "func" ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "anyref" ||
    sig.params.length > 1 ||
    sig.params.some((p) => p.kind !== "anyref")
  )
    return;
  const arity = sig.params.length;
  return ({ body }: WasmFunction<NeutralInstr>) => {
    if (arity === 1 && body[0]?.op !== "local.get") return;
    const call = body[arity],
      save = body[arity + 1];
    if (call?.op !== "call" || save?.op !== "local.set") return;
    const target = physicalFunctionIndex(mod, call.funcIdx);
    if (target === strict || target === slots.sloppyReceiver) return { index: save.index, end: arity + 2 };
  };
}

export function inspectReceiverSites(
  fn: WasmFunction<NeutralInstr>,
  visit: (ops: NeutralInstr[], i: number, op: NeutralInstr) => void,
): void {
  const seen = new Set<NeutralInstr[]>();
  function scan(ops: NeutralInstr[]): void {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      visit(ops, i, op);
      walkChildren(op, scan);
    }
  }
  scan(fn.body);
}

/** The native cursor authenticates its ordinary receiver in its guarded
 * prologue. Only that saved local can share an always-initialized view. */
export function nativeCursorReceiver(fn: WasmFunction<NeutralInstr>, object: number): number | undefined {
  const block = fn.body[0];
  if (block?.op !== "block" || block.blockType.kind !== "empty") return;
  for (let i = 0; i + 9 < block.body.length; i++) {
    const [arg, raw, test, inverse, exit, reload, cast, save, flags, reject] = block.body.slice(i, i + 10);
    if (
      arg?.op !== "local.get" ||
      arg.index !== 0 ||
      raw?.op !== "local.tee" ||
      test?.op !== "object.is" ||
      test.type !== object ||
      inverse?.op !== "i32.eqz" ||
      exit?.op !== "br_if" ||
      exit.depth !== 0 ||
      reload?.op !== "local.get" ||
      reload.index !== raw.index ||
      cast?.op !== "object.as" ||
      cast.nullable ||
      cast.type !== object ||
      save?.op !== "local.tee" ||
      flags?.op !== "record.get" ||
      flags.type !== object ||
      flags.field !== OBJECT_FIELD.flags ||
      reject?.op !== "br_if" ||
      reject.depth !== 0
    )
      continue;
    let writes = 0;
    walkInstructionDag(fn.body, (op) => {
      if ((op.op === "local.tee" || op.op === "local.set") && op.index === save.index) writes++;
    });
    if (writes === 1) return save.index;
  }
}

function collectProbes(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  fn: WasmFunction<NeutralInstr>,
  params: ValType[],
) {
  const probes: Probe[] = [];
  const parents = new Map<number, number>();
  const uncertain = new Set<number>();
  const object = (local: number) => {
    const type = params[local] ?? fn.locals[local - params.length]?.type;
    return (type?.kind === "ref_null" || type?.kind === "ref") && type.typeIdx === slots.object;
  };
  inspectReceiverSites(fn, (ops, i, op) => {
    if ((op.op === "local.set" || op.op === "local.tee") && op.index < params.length) uncertain.add(op.index);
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
  return { probes, uncertain };
}

/**
 * The global that every write of a local loads. The writes need not dominate a use, and a parameter has the caller's
 * value before them, so for a parameter this only predicts what is worth guarding.
 */
export function literalLocals(fn: WasmFunction<NeutralInstr>) {
  const locals = new Map<number, number | undefined>();
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op !== "local.set" && op.op !== "local.tee") return;
    const value = ops[i - 1];
    const global = value?.op === "global.get" ? value.index : undefined;
    locals.set(op.index, !locals.has(op.index) || locals.get(op.index) === global ? global : undefined);
  });
  return locals;
}

/** The global that a key operand of `fn` loads, itself or through a local; see {@link literalLocals}. */
export function literalOperands(fn: WasmFunction<NeutralInstr>) {
  let locals: ReturnType<typeof literalLocals> | undefined;
  return (key: NeutralInstr | undefined): number | undefined =>
    key?.op === "global.get"
      ? key.index
      : key?.op === "local.get"
        ? (locals ??= literalLocals(fn)).get(key.index)
        : undefined;
}

/**
 * The literal property key that an operand of a function of `mod` loads: {@link literalOperands}, where the function's
 * writes say all.
 */
export function literalKeyOperands(mod: PhysicalModuleStorage<NeutralInstr>, hashedString: number) {
  const signatures = indexPhysicalTypes(mod.types).entries;
  return (fn: WasmFunction<NeutralInstr>) => {
    const { params } = signatures[fn.typeIdx]!.definition as FuncTypeDef;
    const literalOf = literalOperands(fn);
    return (key: NeutralInstr | undefined): number | undefined => {
      // A parameter can hold another key than the function's writes to it say.
      if (key?.op === "local.get" && key.index < params.length) return;
      const global = literalOf(key);
      return global !== undefined && literalPropertyKey(mod.globals[global], hashedString) ? global : undefined;
    };
  };
}

function observeCalls(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: WasmFunction<NeutralInstr>,
  helpers: Map<number, Helper>,
  calls: typeof inspectReceiverSites,
) {
  let locals: ReturnType<typeof literalLocals> | undefined;
  calls(fn, (ops, i, op) => {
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

// A scanner keeps its resolved PropEntry in a nullable local. Its key is
// immutable. Each definition must resolve the same proven literal through
// the registered own lookup. The default null cannot complete a record.set.
function cursorStoreKeys(
  fn: WasmFunction<NeutralInstr>,
  slots: NativeReceiverSlots,
  helper: Helper,
  keys: ReadonlyMap<number, number>,
) {
  const sources = new WeakMap<NeutralInstr[], Map<number, number>>();
  for (const { ops, start, parameter } of helper.probes) {
    const key = keys.get(parameter);
    if (key === undefined) continue;
    const assignments = sources.get(ops) ?? new Map<number, number>();
    assignments.set(start + 4, key);
    sources.set(ops, assignments);
  }
  const cells = new Map<number, number | undefined>();
  inspectReceiverSites(fn, (ops, i, op) => {
    if (op.op !== "local.set" && op.op !== "local.tee") return;
    const type = fn.locals[op.index - helper.arity]?.type;
    if (type?.kind !== "ref_null" || type.typeIdx !== slots.propEntry) return;
    const key = sources.get(ops)?.get(i);
    cells.set(op.index, cells.has(op.index) && cells.get(op.index) !== key ? undefined : key);
  });
  // Only accept the exact operand suffix in this sequence. A shared
  // instruction object may have different operands in another arm.
  return (ops: NeutralInstr[], at: number) => {
    const store = ops[at];
    if (store?.op !== "record.set" || store.type !== slots.propEntry || store.field !== PROP_ENTRY_FIELD.value) return;
    let i = at - 1;
    if (ops[i]?.op === "integer.box") {
      i--;
      if (ops[i]?.op === "i32.add" && ops[i - 1]?.op === "i32.const") i -= 2;
      if (ops[i]?.op !== "local.get") return;
    } else if (ops[i]?.op !== "global.get" && ops[i]?.op !== "local.get") return;
    const cell = ops[i - 1];
    if (cell?.op === "local.get") return cells.get(cell.index);
  };
}

/** Only hints. The emitted consumer must check the actual key, receiver,
 * and (when applicable) the exact current prototype before using a descriptor. */
export function receiverHelperSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  indices: ReadonlyMap<number, number>,
  reserve?: (key: number, parent: boolean) => void,
  calls = inspectReceiverSites,
): Map<number, HelperSites> {
  const sites = new Map<number, HelperSites>();
  if (mod.imports.length || !indices.size) return sites;
  const types = indexPhysicalTypes(mod.types).entries;
  const helpers = new Map<number, Helper>();
  const looksUp = callersOf(mod, new Set([slots.findOwn]));
  for (const [i, fn] of mod.functions.entries()) {
    const sig = types[fn.typeIdx]?.definition;
    if (fn.exported || sig?.kind !== "func" || !sig.params.some((t) => t.kind === "anyref") || !looksUp(fn.body))
      continue;
    const { probes, uncertain } = collectProbes(mod, slots, fn, sig.params);
    if (probes.length >= (i === slots.cursor?.arrayScan ? 1 : 2)) {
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
  for (const fn of mod.functions) observeCalls(mod, fn, helpers, calls);
  for (const [index, helper] of helpers) {
    const { probes, keys, uncertain } = helper;
    const provenKeys = new Map<number, number>();
    const storeKeys = slots.cursor?.functions.includes(index) ? new Map<number, number>() : undefined;
    const byArray: HelperSites = Object.assign(new WeakMap(), { provenKeys });
    let inherited = 0;
    for (const { ops, start, parameter, owner } of probes) {
      const key = keys.get(parameter);
      if (key == null) continue;
      if (!literalPropertyKey(mod.globals[key], slots.hashedString)) continue;
      if (!uncertain.has(parameter)) {
        storeKeys?.set(parameter, key);
        if (indices.has(key) || index === slots.cursor?.wordDispatch) provenKeys.set(parameter, key);
      }
      if (!indices.has(key)) continue;
      if (owner !== undefined && !uncertain.has(parameter)) inherited++;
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
    if (inherited >= 2) Object.assign(byArray, { hasMethodPair: true });
    if (storeKeys?.size && sites.has(index))
      Object.assign(byArray, { storeKey: cursorStoreKeys(mod.functions[index]!, slots, helper, storeKeys) });
  }
  return sites;
}
