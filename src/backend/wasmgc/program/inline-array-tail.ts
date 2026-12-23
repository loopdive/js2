// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { buildObjectHintedIndex } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import {
  ASCII_TOKEN_REGION_PARAMETERS,
  asciiTokenRegionOperand,
} from "../../../shared/contracts/ascii-token-region.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { SMALL_INDEX_KEY_COUNT } from "../../../runtime/wasmgc/values/string-index-key-body.js";
import { isLocalAccess, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { SMALL_INTEGER, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { preparedGuardedCallHeat } from "./call-target-profile.js";
import { literalCodeUnits } from "./receiver-written-values.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { receiverViewRealmComparison } from "./realm-state.js";
import {
  guardedBridge,
  operand as receiverOperand,
  remapReceiverLocals,
  type passReceiverArguments,
  type ReceiverViewPair,
} from "./receiver-arguments.js";
import { receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

import { denseTail, type Packed } from "./packed-arrays.js";

type Direct = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
interface Layout {
  readonly packed?: Packed;
  readonly receiverType: number;
  readonly receiverField: number;
  readonly ownSlot: (literal: number) => number | undefined;
  readonly refillOwn: number;
}
interface Tail {
  readonly targetType: number;
  readonly targetField: number;
  readonly tag: number;
  readonly key: number;
  readonly slot: number;
}
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const equal: NeutralInstr = { op: "object.same" };
const isNull: NeutralInstr = { op: "object.is_null" };
const eqz: NeutralInstr = { op: "i32.eqz" };
const any: ValType = { kind: "anyref" };
const i32: ValType = { kind: "i32" };
const empty = { kind: "empty" } as const;
const nullable = (typeIdx: number): ValType => ({ kind: "ref_null", typeIdx });
const test = (typeIdx: number): NeutralInstr => ({ op: "object.is", type: typeIdx });
const cast = (typeIdx: number): NeutralInstr => ({ op: "object.as", type: typeIdx });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const field = (typeIdx: number, fieldIdx: number): NeutralInstr => ({
  op: "record.get",
  type: typeIdx,
  field: fieldIdx,
});
const local = (ins: NeutralInstr | undefined, index: number) => ins?.op === "local.get" && ins.index === index;

function sites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  layout: Layout,
  direct: Direct,
  tail: number,
  projectedTail: number | undefined,
) {
  const types = indexPhysicalTypes(mod.types).entries;
  const plans = new Map<number, Tail>();
  for (const [wrapper, route] of direct) {
    const fn = mod.functions[wrapper]!,
      sig = types[fn.typeIdx]?.definition;
    const block = fn.body[0];
    if (
      sig?.kind !== "func" ||
      sig.params.length !== 3 ||
      sig.params[0]?.kind !== "anyref" ||
      sig.params[1]?.kind !== "anyref" ||
      sig.params[2]?.kind !== "ref_null" ||
      sig.params[2].typeIdx !== receiverViewType(slots) ||
      sig.results.length !== 1 ||
      sig.results[0]?.kind !== "anyref" ||
      block?.op !== "block" ||
      !guardedBridge(block, types)
    )
      continue;
    const ops = block.body;
    const firstTest = ops[1],
      guardField = ops[6],
      tag = ops[7],
      invoke = ops[route.call];
    if (
      firstTest?.op !== "object.is" ||
      guardField?.op !== "record.get" ||
      tag?.op !== "i32.const" ||
      !local(ops[10], 1) ||
      ops[11]?.op !== "object.as" ||
      ops[11].nullable ||
      !local(ops[11 + route.receiver], 0) ||
      !local(ops[route.call - 1], 2) ||
      !ops
        .slice(12, route.call)
        .every((op) => op.op === "local.get" || op.op === "i32.const" || op.op === "object.null") ||
      invoke?.op !== "call" ||
      physicalFunctionIndex(mod, invoke.funcIdx) !== route.entry ||
      ops.length !== route.call + 2 ||
      ops.at(-1)?.op !== "return"
    )
      continue;
    const target = mod.functions[route.entry]!;
    const targetSig = types[target.typeIdx]?.definition;
    if (targetSig?.kind !== "func") continue;
    const body = target.body;
    const [receiver, key] = body;
    const forwardsView = body.length === 9 && local(body[2], targetSig.params.length - 1);
    const [probe, save, result, nil, branch, ret] = body.slice(forwardsView ? 3 : 2);
    const called = probe?.op === "call" ? physicalFunctionIndex(mod, probe.funcIdx) : undefined;
    if (
      body.length !== (forwardsView ? 9 : 8) ||
      !local(receiver, route.receiver) ||
      key?.op !== "global.get" ||
      !literalPropertyKey(mod.globals[key.index], slots.hashedString) ||
      called === undefined ||
      called !== (forwardsView ? projectedTail : tail) ||
      save?.op !== "local.set" ||
      !local(result, save.index) ||
      nil?.op !== "object.is_null" ||
      branch?.op !== "if" ||
      branch.blockType.kind !== "val" ||
      branch.blockType.type.kind !== "anyref" ||
      branch.else?.length !== 1 ||
      !local(branch.else[0], save.index) ||
      ret?.op !== "return"
    )
      continue;
    const slot = layout.ownSlot(key.index);
    if (slot !== undefined)
      plans.set(wrapper, {
        targetType: firstTest.type,
        targetField: guardField.field,
        tag: tag.value,
        key: key.index,
        slot,
      });
  }
  return plans;
}

/** Read the own-only slot or resolve its retired descriptor with the common
 * native own lookup. A live negative entry still goes to the original wrapper. */
export function inlineArrayTail(
  slots: NativeReceiverSlots,
  layout: Layout,
  plan: Tail,
  indexKeys: { readonly arrayType: number; readonly global: number },
  lengthKey: number,
  fallback: Extract<NeutralInstr, { op: "call" }>,
  at: Record<
    | "receiver"
    | "method"
    | "view"
    | "object"
    | "map"
    | "entry"
    | "value"
    | "mask"
    | "index"
    | "key"
    | "descriptorFlags",
    number
  > & { readonly proof?: number },
  projectedMiss?: number,
): NeutralInstr[] {
  const { object, propEntry, propMap, hashedString } = slots;
  const candidate = (): NeutralInstr[] => [
    get(at.map),
    ...buildObjectHintedIndex(hashedString, at.key, [get(at.mask)]),
    { op: "sequence.get", type: propMap },
  ];
  const blockDense = (packed: Packed): NeutralInstr => ({
    op: "block",
    blockType: empty,
    body: [...denseTail(slots, packed, at.object), tee(at.value), isNull, miss, get(at.value), { op: "br", depth: 2 }],
  });
  const checkedTable = (): NeutralInstr[] => [
    get(at.object),
    field(object, OBJECT_FIELD.props),
    tee(at.map),
    isNull,
    miss,
    get(at.map),
    { op: "sequence.length" },
    tee(at.mask),
    eqz,
    miss,
    get(at.mask),
    n(1),
    { op: "i32.sub" },
    set(at.mask),
  ];
  const hintedEntry = (): NeutralInstr[] => [
    ...candidate(),
    tee(at.entry),
    isNull,
    miss,
    get(at.entry),
    field(propEntry, PROP_ENTRY_FIELD.key),
    get(at.key),
    equal,
  ];
  const checkedValue = (): NeutralInstr[] => [
    get(at.entry),
    field(propEntry, PROP_ENTRY_FIELD.flags),
    n(flags.accessor | flags.tombstone),
    { op: "i32.and" },
    miss,
    get(at.entry),
    field(propEntry, PROP_ENTRY_FIELD.value),
  ];
  // The Array brand and live table are the native tail helper's own lookup
  // preconditions. On a hint miss, compare the already evaluated key by value.
  const indexEntry: NeutralInstr = {
    op: "block",
    blockType: empty,
    body: [
      {
        op: "block",
        blockType: empty,
        body: [...hintedEntry(), { op: "br_if", depth: 1 }],
      },
      get(at.object),
      { op: "object.non_null" },
      get(at.key),
      { op: "call", funcIdx: slots.findOwn },
      tee(at.entry),
      isNull,
      { op: "br_if", depth: 1 },
    ],
  };
  const key = (idx: number): NeutralInstr[] => [global(idx), cast(hashedString), set(at.key)];
  return [
    set(at.view),
    set(at.method),
    set(at.receiver),
    {
      op: "block",
      blockType: { kind: "val", type: any },
      body: [
        {
          op: "block",
          blockType: empty,
          body: [
            get(at.method),
            test(plan.targetType),
            eqz,
            miss,
            get(at.method),
            cast(plan.targetType),
            field(plan.targetType, plan.targetField),
            n(plan.tag),
            { op: "i32.ne" },
            miss,
            global(slots.state),
            n(BUILTIN_REALM_INITIALIZED),
            { op: "i32.ne" },
            miss,
            ...(projectedMiss === undefined
              ? [
                  get(at.receiver),
                  test(layout.receiverType),
                  eqz,
                  miss,
                  get(at.receiver),
                  cast(layout.receiverType),
                  field(layout.receiverType, layout.receiverField),
                  get(at.view),
                  equal,
                  eqz,
                  miss,
                ]
              : [
                  get(at.view),
                  global(projectedMiss),
                  receiverViewRealmComparison(layout.receiverType, receiverViewType(slots), projectedMiss),
                  miss,
                ]),
            get(at.view),
            isNull,
            miss,
            get(at.receiver),
            cast(object),
            tee(at.object),
            field(object, OBJECT_FIELD.flags),
            miss,
            ...(at.proof === undefined ? [] : [get(at.object), set(at.proof)]),
            get(at.view),
            n(plan.slot),
            { op: "sequence.get", type: receiverViewType(slots) },
            tee(at.entry),
            isNull,
            miss,
            get(at.entry),
            field(propEntry, PROP_ENTRY_FIELD.flags),
            tee(at.descriptorFlags),
            n(flags.tombstone),
            { op: "i32.and" },
            {
              op: "if",
              blockType: empty,
              then: [
                get(at.object),
                global(plan.key),
                n(plan.slot),
                { op: "call", funcIdx: layout.refillOwn },
                tee(at.entry),
                isNull,
                { op: "br_if", depth: 1 },
                get(at.entry),
                field(propEntry, PROP_ENTRY_FIELD.flags),
                set(at.descriptorFlags),
              ],
            },
            get(at.descriptorFlags),
            n(flags.accessor | flags.tombstone),
            { op: "i32.and" },
            miss,
            get(at.entry),
            field(propEntry, PROP_ENTRY_FIELD.value),
            tee(at.value),
            test(object),
            eqz,
            miss,
            get(at.value),
            cast(object),
            tee(at.object),
            field(object, OBJECT_FIELD.flags),
            n(flags.arrayExotic),
            { op: "i32.and" },
            eqz,
            miss,
            ...(layout.packed ? [blockDense(layout.packed)] : []),
            ...checkedTable(),
            ...key(lengthKey),
            ...hintedEntry(),
            eqz,
            miss,
            ...checkedValue(),
            tee(at.value),
            test(SMALL_INTEGER),
            eqz,
            miss,
            get(at.value),
            cast(SMALL_INTEGER),
            { op: "integer.unbox" },
            n(1),
            { op: "i32.sub" },
            tee(at.index),
            n(SMALL_INDEX_KEY_COUNT),
            { op: "i32.ge_u" },
            miss,
            global(indexKeys.global),
            get(at.index),
            { op: "sequence.get", type: indexKeys.arrayType },
            cast(hashedString),
            set(at.key),
            indexEntry,
            ...checkedValue(),
            tee(at.value),
            isNull,
            miss,
            get(at.value),
            { op: "br", depth: 1 },
          ],
        },
        ...(at.proof === undefined ? [] : [{ op: "object.null" as const, type: object }, set(at.proof)]),
        get(at.receiver),
        get(at.method),
        get(at.view),
        fallback,
      ],
    },
  ];
}

/** The exact ordinary receiver and initialized realm prefix used by native
 * scanners. The first 14 instructions touch only these two scratch locals. */
export function scannerOwnerPrefix(ops: NeutralInstr[], slots: NativeReceiverSlots) {
  const [
    state,
    ready,
    ne,
    realmExit,
    arg,
    raw,
    objectTest,
    inverse,
    typeExit,
    reload,
    objectCast,
    receiver,
    flags,
    flagsExit,
  ] = ops;
  if (
    state?.op !== "global.get" ||
    state.index !== slots.state ||
    ready?.op !== "i32.const" ||
    ready.value !== BUILTIN_REALM_INITIALIZED ||
    ne?.op !== "i32.ne" ||
    ![realmExit, typeExit, flagsExit].every((op) => op?.op === "br_if" && op.depth === 0) ||
    !local(arg, 0) ||
    raw?.op !== "local.tee" ||
    objectTest?.op !== "object.is" ||
    objectTest.type !== slots.object ||
    inverse?.op !== "i32.eqz" ||
    !local(reload, raw.index) ||
    objectCast?.op !== "object.as" ||
    objectCast.nullable ||
    objectCast.type !== slots.object ||
    receiver?.op !== "local.tee" ||
    flags?.op !== "record.get" ||
    flags.type !== slots.object ||
    flags.field !== OBJECT_FIELD.flags ||
    raw.index === receiver.index
  )
    return;
  return { end: 14, raw, receiver, objectCast };
}

/** Consume the successful context probe's checked receiver and its live view.
 * The alternate arm retains all original guards for any unproved caller. */
function checkedDispatch(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  slots: NativeReceiverSlots,
  layout: Layout,
): NeutralInstr[] | undefined {
  const view = sig.params.length - 1;
  const block = fn.body[0];
  if (
    view !== ASCII_TOKEN_REGION_PARAMETERS ||
    block?.op !== "block" ||
    block.blockType.kind !== "empty" ||
    sig.params[0]?.kind !== "anyref" ||
    sig.params[view]?.kind !== "ref_null" ||
    sig.params[view].typeIdx !== receiverViewType(slots) ||
    sig.results.length !== 1 ||
    sig.results[0]?.kind !== "i32"
  )
    return;
  const prefix = scannerOwnerPrefix(block.body, slots);
  if (!prefix) return;
  const { raw, receiver } = prefix;
  const [parentArg, parent, saveParent, viewArg, nil, choose, saveView] = block.body.slice(prefix.end);
  if (
    !local(parentArg, receiver.index) ||
    parent?.op !== "record.get" ||
    parent.type !== slots.object ||
    parent.field !== OBJECT_FIELD.proto ||
    saveParent?.op !== "local.set" ||
    !local(viewArg, view) ||
    nil?.op !== "object.is_null" ||
    choose?.op !== "if" ||
    choose.blockType.kind !== "val" ||
    choose.blockType.type.kind !== "ref_null" ||
    choose.blockType.type.typeIdx !== receiverViewType(slots) ||
    choose.else?.length !== 1 ||
    !local(choose.else[0], view) ||
    saveView?.op !== "local.set" ||
    // The projected view fallback itself must be a pure extraction.
    raw.index <= view ||
    receiver.index <= view ||
    saveParent.index <= view ||
    saveView.index <= view ||
    new Set([raw.index, receiver.index, saveParent.index, saveView.index]).size !== 4
  )
    return;
  const [owner, layoutTest, extract] = choose.then;
  if (
    choose.then.length !== 3 ||
    !local(owner, receiver.index) ||
    layoutTest?.op !== "object.is" ||
    layoutTest.type !== layout.receiverType ||
    extract?.op !== "if" ||
    extract.then.length !== 3 ||
    !local(extract.then[0], receiver.index) ||
    extract.then[1]?.op !== "object.as" ||
    extract.then[1].nullable ||
    extract.then[1].type !== layout.receiverType ||
    extract.then[2]?.op !== "record.get" ||
    extract.then[2].type !== layout.receiverType ||
    extract.then[2].field !== layout.receiverField ||
    extract.else?.length !== 1 ||
    extract.else[0]?.op !== "global.get"
  )
    return;
  const proof = view + 1;
  const remap = (i: number) => (i >= proof ? i + 1 : i);
  const fallback = block.body
    .slice(0, 21)
    .map((op, i) => (i < prefix.end && op.op === "br_if" ? { ...op, depth: 1 } : op));
  return [
    {
      ...block,
      body: [
        get(proof),
        isNull,
        {
          op: "if",
          blockType: empty,
          then: remapReceiverLocals(fallback, remap),
          else: [
            get(proof),
            set(remap(raw.index)),
            get(proof),
            set(remap(receiver.index)),
            get(proof),
            parent,
            set(remap(saveParent.index)),
            get(view),
            set(remap(saveView.index)),
          ],
        },
        ...remapReceiverLocals(block.body.slice(21), remap),
      ],
    },
    ...remapReceiverLocals(fn.body.slice(1), remap),
  ];
}

export function inlineGuardedArrayTails<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: M,
  slots: NativeReceiverSlots | undefined,
  layout: Layout | undefined,
  direct: Direct | undefined,
  projectedTail: number | undefined,
  projectedDispatch: number | undefined,
  publishCheckedDispatch?: (target: number) => void,
  heat?: ReturnType<typeof preparedGuardedCallHeat>,
  pairs?: { readonly misses: number; readonly prove: () => ReadonlyMap<number, ReceiverViewPair> },
): M {
  const tail = slots?.cursor?.arrayTail,
    length = slots?.cursor?.tailLengthKey,
    keys = slots?.cursor?.indexKeys;
  if (
    !slots ||
    !layout ||
    layout.refillOwn < 0 ||
    !direct?.size ||
    tail === undefined ||
    projectedDispatch === undefined ||
    length === undefined ||
    !keys ||
    mod.imports.length ||
    !literalPropertyKey(mod.globals[length], slots.hashedString)
  )
    return mod;
  const literalArray = mod.globals[keys.global]?.init.at(-1);
  if (
    literalArray?.op !== "sequence.new_fixed" ||
    literalArray.type !== keys.arrayType ||
    literalArray.length !== SMALL_INDEX_KEY_COUNT
  )
    return mod;
  const plans = sites(mod, slots, layout, direct, tail, projectedTail);
  if (!plans.size) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const sig = types[mod.functions[index]?.typeIdx ?? -1]?.definition;
    return sig?.kind === "func" ? sig : undefined;
  };
  const target = (op: NeutralInstr) => (op.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined);
  const dispatcher = mod.functions[projectedDispatch];
  const dispatchSig = signature(projectedDispatch);
  const checkedBody = dispatcher && dispatchSig && checkedDispatch(dispatcher, dispatchSig, slots, layout);
  const checkedIndex = mod.functions.length;
  const units = new Map(
    mod.invocationContext?.sourceMethods?.targets.map((source) => [
      physicalFunctionIndex(mod, source.handle),
      source.unitId,
    ]),
  );
  const isPlannedSite = (call: Extract<NeutralInstr, { op: "call" }>, plan: Tail) => {
    const profile = call.callTargetProfile;
    const unit = units.get(plan.tag);
    const key = unit && profile && heat?.get(profile.unitId)?.get(profile.value)?.get(unit)?.arrayTailReadKey;
    if (!key) return false;
    const literal = literalCodeUnits(mod, plan.key, slots.hashedString);
    return literal?.length === key.length && literal.every((code, index) => code === key.charCodeAt(index));
  };
  let projectedPairs: ReadonlyMap<number, ReceiverViewPair> | undefined;
  let sharesProof = false;
  let changed = false;
  const functions = mod.functions.map((fn, id) => {
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return fn;
    const view = sig.params.length - 1;
    const viewType = sig.params[view];
    if (viewType?.kind !== "ref_null" || viewType.typeIdx !== receiverViewType(slots)) return fn;
    const writes = new Set<number>();
    let hasDispatch = false;
    const candidates: { op: Extract<NeutralInstr, { op: "call" }>; plan: Tail; index: number }[] = [];
    const arrays = new Set([fn.body]);
    for (const ops of arrays)
      for (const [i, op] of ops.entries()) {
        walkChildren(op, (child) => arrays.add(child));
        if (isLocalAccess(op) && op.op !== "local.get") writes.add(op.index);
        if (op.op !== "call" || !local(ops[i - 1], view)) continue;
        const target = physicalFunctionIndex(mod, op.funcIdx);
        if (target === projectedDispatch) hasDispatch = true;
        const plan = plans.get(target);
        if (plan && ops === fn.body) candidates.push({ op, plan, index: i });
      }
    // A scanner already has a stable receiver view. Spend at most one copy
    // of the probe in that function, never in the individual cold consumers.
    if (!hasDispatch || writes.has(view)) return fn;
    // The existing one-site case needs no profiling. If there are multiple
    // tail reads, use the Prepared edge to identify the dispatch producer.
    const ranked = candidates.length === 1 ? candidates : candidates.filter(({ op, plan }) => isPlannedSite(op, plan));
    const selected = ranked.length === 1 ? ranked[0] : undefined;
    if (!selected) return fn;
    const saveContext = fn.body[selected.index + 1];
    const dispatchOperands = selected.index + 2;
    const dispatchCall = dispatchOperands + ASCII_TOKEN_REGION_PARAMETERS + 1;
    const inputs = fn.body.slice(dispatchOperands, dispatchCall);
    const receiver = receiverOperand(fn.body, selected.index, 3, signature, target);
    const pair = pairs && receiver && (projectedPairs ??= pairs.prove()).get(id);
    const projectedMiss =
      pairs && pair && receiver && pair.receiver === receiver.local && pair.view === view && !writes.has(receiver.local)
        ? pairs.misses
        : undefined;
    const forwardProof =
      checkedBody &&
      receiver &&
      !writes.has(receiver.local) &&
      saveContext?.op === "local.set" &&
      target(fn.body[dispatchCall] ?? miss) === projectedDispatch &&
      local(inputs[asciiTokenRegionOperand("receiver")], receiver.local) &&
      local(inputs[asciiTokenRegionOperand("context")], saveContext.index) &&
      local(inputs.at(-1), view) &&
      inputs.every(
        (op) => op.op === "local.get" || op.op === "global.get" || op.op === "i32.const" || op.op === "object.null",
      );
    const locals = [...fn.locals];
    const add = (name: string, type: ValType) => sig.params.length + locals.push({ name, type }) - 1;
    const at = {
      receiver: add("tailReceiver", any),
      method: add("tailMethod", any),
      view: add("tailView", nullable(receiverViewType(slots))),
      object: add("tailObject", nullable(slots.object)),
      map: add("tailMap", nullable(slots.propMap)),
      entry: add("tailEntry", nullable(slots.propEntry)),
      value: add("tailValue", any),
      mask: add("tailMask", i32),
      index: add("tailIndex", i32),
      key: add("tailKey", nullable(slots.hashedString)),
      descriptorFlags: add("tailDescriptorFlags", i32),
      proof: forwardProof ? add("tailCheckedReceiver", nullable(slots.object)) : undefined,
    };
    const body = [
      ...fn.body.slice(0, selected.index),
      ...inlineArrayTail(slots, layout, selected.plan, keys, length, selected.op, at, projectedMiss),
      ...(at.proof === undefined
        ? fn.body.slice(selected.index + 1)
        : [
            ...fn.body.slice(selected.index + 1, dispatchCall),
            get(at.proof),
            { op: "call" as const, funcIdx: checkedIndex },
            ...fn.body.slice(dispatchCall + 1),
          ]),
    ];
    sharesProof ||= forwardProof === true;
    changed = true;
    return { ...fn, body, locals };
  });
  if (!changed) return mod;
  if (!sharesProof || !dispatcher || !dispatchSig || !checkedBody) return { ...mod, functions };
  const typeIdx = types.length;
  const checkedSig = { ...dispatchSig, params: [...dispatchSig.params, nullable(slots.object)] };
  functions[projectedDispatch] = {
    ...dispatcher,
    locals: [],
    body: [
      ...dispatchSig.params.map((_, i) => get(i)),
      { op: "object.null", type: slots.object },
      { op: "call", funcIdx: checkedIndex },
    ],
  };
  functions.push({ ...dispatcher, name: dispatcher.name + "__checked_context", typeIdx, body: checkedBody });
  publishCheckedDispatch?.(checkedIndex);
  return { ...mod, functions, types: [...mod.types, checkedSig] };
}
