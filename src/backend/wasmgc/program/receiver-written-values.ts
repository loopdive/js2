// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  localGet as get,
  localSet as set,
  localTee as tee,
  i32Const as n,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { literalPropertyKey, nativeWtf16LiteralData } from "./literal-property-key.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { predicateUndefinedSource } from "./predicate-entries.js";
import {
  guardedBridge,
  remapReceiverLocals,
  type ReceiverPairTransfers,
  type passReceiverArguments,
} from "./receiver-arguments.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { preparedGuardedCallHeat } from "./call-target-profile.js";

type Read = ReturnType<typeof boundRead>;
type Direct = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const isGet = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const anyResult = (op: NeutralInstr | undefined): op is Extract<NeutralInstr, { op: "if" }> =>
  op?.op === "if" && op.blockType.kind === "val" && op.blockType.type.kind === "anyref";

export function literalCodeUnits(mod: PhysicalModuleStorage<NeutralInstr>, key: number, hashedString: number) {
  return nativeWtf16LiteralData(mod.globals[key], hashedString)?.chars.map((op) => op.value);
}

// Match the exact bound read. Its non-null arm runs no JS, even when the
// resolved property is inherited. A null result must use the original binder.
export function boundDescriptorRead(
  ops: readonly NeutralInstr[],
  start: number,
  slots: NativeReceiverSlots,
  binder: (op: NeutralInstr | undefined) => boolean,
) {
  const [view, slot, cell, value, save, test, read] = ops.slice(start, start + 7);
  if (
    (view?.op !== "local.get" && view?.op !== "global.get") ||
    slot?.op !== "i32.const" ||
    cell?.op !== "sequence.get" ||
    cell.type !== (view.op === "global.get" ? slots.propMap : receiverViewType(slots)) ||
    value?.op !== "record.get" ||
    value.type !== slots.propEntry ||
    value.field !== PROP_ENTRY_FIELD.value ||
    save?.op !== "local.tee" ||
    test?.op !== "object.is_null" ||
    !anyResult(read) ||
    read.else?.length !== 1 ||
    !isGet(read.else[0], save.index) ||
    read.then.length !== 5
  )
    return;
  const [receiver, key, diagnostic, boundSlot, bind] = read.then;
  if (
    receiver?.op !== "local.get" ||
    key?.op !== "global.get" ||
    diagnostic?.op !== "i32.const" ||
    boundSlot?.op !== "i32.const" ||
    boundSlot.value !== slot.value ||
    !binder(bind)
  )
    return;
  return { view, slot: slot.value, cached: save.index, receiver: receiver.index, key: key.index, end: start + 7 };
}

export function boundRead(
  ops: readonly NeutralInstr[],
  start: number,
  slots: NativeReceiverSlots,
  binder: (op: NeutralInstr | undefined) => boolean,
) {
  const read = boundDescriptorRead(ops, start, slots, binder);
  if (read?.view.op === "local.get") return { ...read, view: read.view.index };
}

export function extendValueWrapper(
  original: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  at: number,
  added: number,
  typeIdx: number,
  target: number,
  suffix: string,
): WasmFunction<NeutralInstr> {
  const block = original.body[0] as Extract<NeutralInstr, { op: "block" }>;
  const hit = [...block.body];
  const args = Array.from({ length: added }, (_, i) => get(sig.params.length + i));
  hit.splice(at, 1, ...args, call(target));
  return {
    ...original,
    name: original.name + suffix,
    typeIdx,
    body: [{ ...block, body: hit }, ...original.body.slice(1)],
  };
}

function readPair(ops: NeutralInstr[], start: number, read: (ops: NeutralInstr[], at: number) => Read) {
  const first = read(ops, start);
  if (!first) return;
  const firstSave = ops[first.end];
  const second = read(ops, first.end + 1);
  if (!second) return;
  const secondSave = ops[second.end];
  if (
    firstSave?.op !== "local.set" ||
    secondSave?.op !== "local.set" ||
    firstSave.index === secondSave.index ||
    first.receiver !== second.receiver ||
    first.view !== second.view ||
    first.key === second.key ||
    first.slot === second.slot
  )
    return;
  const inputs = [first.receiver, first.view, first.cached, second.cached];
  if (
    inputs.includes(firstSave.index) ||
    inputs.includes(secondSave.index) ||
    [first.cached, second.cached].some((cache) => cache === first.receiver || cache === first.view)
  )
    return;
  return { first, firstSave, second, secondSave, start, end: second.end + 1 };
}

type Pair = NonNullable<ReturnType<typeof readPair>>;
const pairParams = [anyref, anyref, i32];
const isNil: NeutralInstr = { op: "object.is_null" };
const readPairSuffix = "__read_pair";

/** The pair's values are valid only when both original reads and the
 * already evaluated method lookup hit live data. A getter's result can
 * still enter the same method through its ordinary guarded bridge. */
function passReceiverReadPairs(
  mod: PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
  slots: NativeReceiverSlots,
  binder: number,
  direct: Direct,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
  moved?: (entry: number, target: number) => void,
  pairTransfers?: ReceiverPairTransfers,
) {
  const boolean = mod.invocationContext?.booleanDemand;
  const sourceMethods = mod.invocationContext?.sourceMethods;
  if (!boolean) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const type = types[mod.functions[index]?.typeIdx ?? -1]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const match = directCallMatcher(mod);
  const check = physicalFunctionIndex(mod, boolean.check),
    box = physicalFunctionIndex(mod, boolean.box);
  const identity = predicateUndefinedSource(mod, slots.records?.undefinedGlobal);
  const read = (ops: NeutralInstr[], at: number) => boundRead(ops, at, slots, (op) => match(op, binder));
  const byTag = new Map(
    sourceMethods?.targets.map((source) => [physicalFunctionIndex(mod, source.handle), source.unitId]),
  );
  const methods = new Map<number, { pair: Pair; signature: FuncTypeDef }>();
  const wrappers = new Map<number, { entry: number; at: number; signature: FuncTypeDef; tag: number }>();
  for (const [wrapper, { entry, receiver, call: at }] of direct) {
    const fn = mod.functions[entry]!,
      bridge = mod.functions[wrapper]!;
    const sig = signature(entry),
      bridgeSig = signature(wrapper);
    const block = bridge.body[0];
    if (
      !sig ||
      !bridgeSig ||
      bridge.locals.length ||
      block?.op !== "block" ||
      !guardedBridge(block, types) ||
      !match(block.body[at], entry) ||
      block.body.length !== at + 2 ||
      block.body[at + 1]?.op !== "return" ||
      !block.body
        .slice(10, at)
        .every(
          ({ op }) =>
            op === "local.get" ||
            op === "object.as" ||
            op === "i32.const" ||
            op === "object.null" ||
            op === "global.get",
        )
    )
      continue;
    const tag = block.body[7];
    if (tag?.op !== "i32.const") continue;
    let start = 0;
    // Recognize only local initialization and the realm's pure Boolean
    // conversion before the two reads. No unknown call can cross this edge.
    while (start < 12) {
      const a = fn.body[start],
        b = fn.body[start + 1],
        c = fn.body[start + 2];
      if (identity(a) && b?.op === "local.set" && b.index >= sig.params.length) start += 2;
      else if (a?.op === "local.get" && match(b, check) && c?.op === "local.set" && c.index >= sig.params.length)
        start += 3;
      else break;
    }
    const pair = readPair(fn.body, start, read);
    if (
      !pair ||
      pair.first.receiver !== receiver ||
      pair.first.view !== sig.params.length - 1 ||
      [pair.first.cached, pair.second.cached, pair.firstSave.index, pair.secondSave.index].some(
        (i) => i < sig.params.length,
      ) ||
      !literalPropertyKey(mod.globals[pair.first.key], slots.hashedString) ||
      !literalPropertyKey(mod.globals[pair.second.key], slots.hashedString)
    )
      continue;
    methods.set(entry, { pair, signature: sig });
    wrappers.set(wrapper, { entry, at, signature: bridgeSig, tag: tag.value });
  }
  if (!wrappers.size) return;

  type Site = {
    pair: Pair;
    method: NonNullable<Read>;
    invoke: Extract<NeutralInstr, { op: "call" }>;
    at: number;
    wrapper: number;
  };
  const sites = new Map<number, Site>();
  const targets = new Set<number>();
  for (const [owner, fn] of mod.functions.entries()) {
    if (signature(owner)?.kind !== "func") continue;
    for (let start = 0; start < fn.body.length; start++) {
      const pair = readPair(fn.body, start, read);
      if (!pair || !isGet(fn.body[pair.end], pair.first.receiver)) continue;
      const method = read(fn.body, pair.end + 1);
      if (
        !method ||
        method.receiver !== pair.first.receiver ||
        method.view !== pair.first.view ||
        [pair.first.receiver, pair.first.view, pair.firstSave.index, pair.secondSave.index].includes(method.cached)
      )
        continue;
      let at = method.end;
      let operands = 2;
      // Any nested getter or other call is inadmissible. Keep the two
      // authenticated producer shapes and their original evaluation order.
      while (at - method.end < 16) {
        if (fn.body[at]?.op === "local.get") at++;
        else if (fn.body[at]?.op === "i32.const" && match(fn.body[at + 1], box)) at += 2;
        else break;
        operands++;
      }
      const invoke = fn.body[at];
      if (invoke?.op !== "call" || !isGet(fn.body[at - 1], method.view)) continue;
      const wrapper = physicalFunctionIndex(mod, invoke.funcIdx);
      const bridge = wrappers.get(wrapper);
      const callee = bridge && methods.get(bridge.entry)?.pair;
      if (
        !callee ||
        !bridge ||
        owner === bridge.entry ||
        bridge.signature.params.length !== operands ||
        pair.first.key !== callee.first.key ||
        pair.second.key !== callee.second.key ||
        pair.first.slot !== callee.first.slot ||
        pair.second.slot !== callee.second.slot
      )
        continue;
      if (heat?.size) {
        const source = byTag.get(bridge.tag),
          profile = invoke.callTargetProfile;
        const proof = source && profile && heat.get(profile.unitId)?.get(profile.value)?.get(source)?.readPairKeys;
        if (
          !proof ||
          !proof.every((key, i) => {
            const bytes = literalCodeUnits(mod, i === 0 ? pair.first.key : pair.second.key, slots.hashedString);
            return bytes?.length === key.length && bytes.every((unit, j) => unit === key.charCodeAt(j));
          })
        )
          continue;
      }
      // One local proof per body. A method that is also a destination can
      // reestablish it only from the same prefix before forwarding it again.
      const prefix = methods.get(owner)?.pair;
      if (prefix && pair.start < prefix.end && pair.start !== prefix.start) continue;
      sites.set(owner, { pair, method, invoke, at, wrapper });
      targets.add(bridge.entry);
      break;
    }
  }
  if (!targets.size) return;

  let nextType = types.length;
  const extend = (type: FuncTypeDef) => {
    mod.types.push({ ...type, params: [...type.params, ...pairParams] });
    return nextType++;
  };
  const entries = new Map<number, number>();
  for (const entry of targets) {
    const fn = mod.functions[entry]!;
    const clone =
      mod.functions.push({ ...fn, name: fn.name + readPairSuffix, typeIdx: extend(methods.get(entry)!.signature) }) - 1;
    entries.set(entry, clone);
    pairTransfers?.inherit(entry, clone);
  }
  const relay = new Map<number, number>();
  for (const { wrapper } of sites.values()) {
    if (relay.has(wrapper)) continue;
    const bridge = wrappers.get(wrapper)!;
    const fn = extendValueWrapper(
      mod.functions[wrapper]!,
      bridge.signature,
      bridge.at,
      pairParams.length,
      extend(bridge.signature),
      entries.get(bridge.entry)!,
      readPairSuffix,
    );
    const clone = mod.functions.push(fn) - 1;
    relay.set(wrapper, clone);
    pairTransfers?.inherit(wrapper, clone);
    if (fn.body[0]?.op === "block") pairTransfers?.forward(clone, fn.body[0].body[bridge.at + pairParams.length]);
  }
  for (const owner of new Set([...sites.keys(), ...targets])) {
    const original = mod.functions[owner]!;
    const params = signature(owner)!.params.length;
    const site = sites.get(owner);
    const entry = entries.get(owner);
    const body = [...original.body];
    const locals = [...original.locals];
    const miss = params + locals.length;
    const prefix = entry === undefined ? undefined : methods.get(owner)!.pair;
    let prefixProofOps = 0;
    if (site) {
      locals.push({ name: "readPairMiss", type: i32 });
      const { pair, method, at, invoke } = site;
      const redirected = { ...invoke, funcIdx: relay.get(site.wrapper)! };
      pairTransfers?.redirect(invoke, redirected);
      body.splice(
        at,
        1,
        get(pair.firstSave.index),
        get(pair.secondSave.index),
        get(miss),
        get(method.cached),
        isNil,
        { op: "i32.or" },
        { op: "i32.eqz" },
        redirected,
      );
      const secondProof: NeutralInstr[] = [get(pair.second.cached), isNil, get(miss), { op: "i32.or" }, set(miss)];
      const firstProof: NeutralInstr[] = [get(pair.first.cached), isNil, set(miss)];
      body.splice(pair.end, 0, ...secondProof);
      body.splice(pair.first.end + 1, 0, ...firstProof);
      prefixProofOps = firstProof.length + secondProof.length;
    }
    if (entry === undefined || !prefix) {
      mod.functions[owner] = { ...original, locals, body };
      continue;
    }
    const forwarded = site?.pair.start === prefix.start;
    const end = prefix.end + (forwarded ? prefixProofOps : 0);
    const lowered = remapReceiverLocals(body, (local) => (local < params ? local : local + pairParams.length));
    const pass = [
      get(params),
      tee(prefix.first.cached + pairParams.length),
      set(prefix.firstSave.index + pairParams.length),
      get(params + 1),
      tee(prefix.second.cached + pairParams.length),
      set(prefix.secondSave.index + pairParams.length),
      ...(forwarded ? [n(0), set(miss + pairParams.length)] : []),
    ];
    lowered.splice(prefix.start, end - prefix.start, get(params + 2), {
      op: "if",
      blockType: { kind: "empty" },
      then: pass,
      else: lowered.slice(prefix.start, end),
    });
    mod.functions[entry] = { ...mod.functions[entry]!, locals, body: lowered };
    const fallback = call(entry);
    pairTransfers?.forward(owner, fallback);
    mod.functions[owner] = {
      ...original,
      locals: [],
      body: [...signature(owner)!.params.map((_, i) => get(i)), nil, nil, n(0), fallback],
    };
    moved?.(owner, entry);
  }
}

/** Pass a successful paired own write through an authenticated method edge.
 * The pair's non-null result proves both stores happened without setters.
 * A separate validity bit preserves a written JS null. */
export function passReceiverWrittenValues(
  mod: PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
  slots: NativeReceiverSlots,
  binder: number,
  groups: ReadonlyMap<number, readonly number[]>,
  direct: Direct,
  movedReadPair?: (entry: number, target: number) => void,
  heat?: ReturnType<typeof preparedGuardedCallHeat>,
  typedWrappers?: Map<number, number>,
  pairTransfers?: ReceiverPairTransfers,
) {
  if (!direct.size) return;
  passReceiverReadPairs(mod, slots, binder, direct, heat, movedReadPair, pairTransfers);
  if (!groups.size) return;
  const match = directCallMatcher(mod);
  const read = (ops: NeutralInstr[], i: number): Read => boundRead(ops, i, slots, (op) => match(op, binder));
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const type = types[mod.functions[index]?.typeIdx ?? -1]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const isUndefined = predicateUndefinedSource(mod, slots.records?.undefinedGlobal);
  const methods = new Map<number, { start: number; read: NonNullable<Read>; sig: FuncTypeDef }>();
  const wrappers = new Map<number, { sig: FuncTypeDef; entry: number; call: number }>();
  for (const [wrapper, { entry, receiver, call }] of direct) {
    const sig = signature(entry);
    const wrapperSig = signature(wrapper);
    const block = mod.functions[wrapper]!.body[0];
    if (
      !sig ||
      !wrapperSig ||
      mod.functions[wrapper]!.locals.length !== 0 ||
      block?.op !== "block" ||
      !match(block.body[call], entry) ||
      block.body
        .slice(10, call)
        .some((op) => !["local.get", "global.get", "i32.const", "object.as", "object.null"].includes(op.op))
    )
      continue;
    const { body } = mod.functions[entry]!;
    let start = 0;
    // Local copies preserve the receiver, view and heap. Keep them in the
    // entry and reject parameter writes or any use of the read scratch.
    while (body[start]?.op === "local.get" || isUndefined(body[start])) {
      const save = body[start + 1];
      if (save?.op !== "local.set" || save.index < sig.params.length) break;
      start += 2;
    }
    const first = read(body, start);
    if (!first || first.receiver !== receiver || first.view !== sig.params.length - 1) continue;
    if (first.cached < sig.params.length) continue;
    let observed = false;
    walkInstructionDag([...body.slice(0, start), ...body.slice(first.end)], (op) => {
      if (isLocalAccess(op) && op.index === first.cached) observed = true;
    });
    if (observed) continue;
    methods.set(entry, { start, read: first, sig });
    wrappers.set(wrapper, { sig: wrapperSig, entry, call });
  }
  if (!wrappers.size) return;

  const valueEntries = new Map<number, number>();
  let nextType = types.length;
  const extend = (type: FuncTypeDef) => {
    mod.types.push({ ...type, params: [...type.params, anyref, i32] });
    return nextType++;
  };
  const extendedWrappers = new Map<number, number>();
  const extendWrapper = (id: number, wrapper: NonNullable<ReturnType<typeof wrappers.get>>) => {
    const existing = extendedWrappers.get(id);
    if (existing !== undefined) return existing;
    const { entry, call, sig } = wrapper;
    let valueEntry = valueEntries.get(entry);
    if (valueEntry === undefined) {
      const method = methods.get(entry)!;
      const original = mod.functions[entry]!;
      valueEntry =
        mod.functions.push({
          ...original,
          name: original.name + "__written_value",
          typeIdx: extend(method.sig),
        }) - 1;
      valueEntries.set(entry, valueEntry);
      pairTransfers?.inherit(entry, valueEntry);
    }
    const original = mod.functions[id]!;
    const index =
      mod.functions.push(extendValueWrapper(original, sig, call, 2, extend(sig), valueEntry, "__written_value")) - 1;
    extendedWrappers.set(id, index);
    pairTransfers?.inherit(id, index);
    const guarded = mod.functions[index]!.body[0];
    if (guarded?.op === "block") pairTransfers?.forward(index, guarded.body[call + 2]);
    typedWrappers?.set(index, valueEntry);
    return index;
  };

  for (const [index, fn] of mod.functions.slice().entries()) {
    const body = [...fn.body];
    let changed = false;
    for (let i = body.length - 1; i >= 3; i--) {
      const call = body[i];
      if (call?.op !== "call") continue;
      const keys = groups.get(physicalFunctionIndex(mod, call.funcIdx));
      if (!keys) continue;
      const [receiver, first, second] = body.slice(i - 3, i);
      const [save, prior, test, fallback, merged, base] = body.slice(i + 1, i + 7);
      if (
        receiver?.op !== "local.get" ||
        first?.op !== "local.get" ||
        second?.op !== "local.get" ||
        save?.op !== "local.set" ||
        !isGet(prior, save.index) ||
        test?.op !== "object.is_null" ||
        !anyResult(fallback) ||
        fallback.else?.length !== 1 ||
        !isGet(fallback.else[0], save.index) ||
        merged?.op !== "local.set" ||
        !isGet(base, receiver.index)
      )
        continue;
      const method = read(body, i + 7);
      if (!method || method.receiver !== receiver.index) continue;
      const held = [receiver.index, first.index, second.index, save.index];
      if (held.includes(merged.index) || held.includes(method.cached)) continue;
      let overwritten = false;
      walkInstructionDag(fallback.then, (op) => {
        if (isLocalAccess(op) && op.op !== "local.get" && op.index === save.index) overwritten = true;
      });
      if (overwritten || save.index === receiver.index || save.index === first.index || save.index === second.index)
        continue;
      let at = method.end;
      while (body[at]?.op === "local.get" && at - method.end < 16) at++;
      const invoke = body[at];
      if (invoke?.op !== "call") continue;
      const id = physicalFunctionIndex(mod, invoke.funcIdx);
      const wrapper = wrappers.get(id);
      if (!wrapper || wrapper.sig.params.length !== at - method.end + 2 || !isGet(body[at - 1], method.view)) continue;
      const written = keys.indexOf(methods.get(wrapper.entry)!.read.key);
      if (written < 0) continue;
      if (written === 0) {
        const left = literalCodeUnits(mod, keys[0]!, slots.hashedString);
        const right = literalCodeUnits(mod, keys[1]!, slots.hashedString);
        if (!left || !right || (left.length === right.length && left.every((unit, j) => unit === right[j]))) continue;
      }
      const target = extendWrapper(id, wrapper);
      const redirected = { ...invoke, funcIdx: target };
      pairTransfers?.redirect(invoke, redirected);
      body.splice(
        at,
        1,
        written === 0 ? first : second,
        get(save.index),
        { op: "object.is_null" },
        get(method.cached),
        { op: "object.is_null" },
        { op: "i32.or" },
        { op: "i32.eqz" },
        redirected,
      );
      changed = true;
    }
    if (changed) mod.functions[index] = { ...fn, body };
  }
  for (const [entry, valueEntry] of valueEntries) {
    const method = methods.get(entry)!;
    const original = mod.functions[entry]!;
    const parameter = method.sig.params.length;
    const { start, read } = method;
    const body = remapReceiverLocals(original.body, (local) => (local < parameter ? local : local + 2));
    body.splice(start, read.end - start, get(parameter + 1), {
      op: "if",
      blockType: { kind: "val", type: anyref },
      then: [get(parameter)],
      else: body.slice(start, read.end),
    });
    mod.functions[valueEntry] = { ...mod.functions[valueEntry]!, body };
    // Share the original body; other call sites retain their original ABI.
    const fallback = call(valueEntry);
    pairTransfers?.forward(entry, fallback);
    mod.functions[entry] = {
      ...original,
      locals: [],
      body: [
        ...method.sig.params.map((_, i) => get(i)),
        { op: "object.null", type: COMPARABLE_OBJECT },
        n(0),
        fallback,
      ],
    };
  }
  return valueEntries;
}
