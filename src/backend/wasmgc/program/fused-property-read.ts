// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PropertyReadTrainingRequest } from "./property-read-profile.js";
import { normalizedOwnRead, shareLocalsAndProfile } from "./inline-own-data-read.js";
import { isLocalAccess, walkInstructionDag, rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";

import { fusePropertyConsumers } from "./fused-property-numbers.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { passReceiverArguments } from "./receiver-arguments.js";
import { specializeReceiverReads } from "./receiver-layout.js";
import { foldSloppyReceivers } from "./sloppy-receiver-prologue.js";
import { fuseFieldTests } from "./literal-field-tests.js";
import { compactRecords } from "./compact-records.js";
import { specializeCursorGuards } from "./cursor-guard-proofs.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

interface ReadSlots {
  readonly probes?: readonly number[];
  readonly receiverLayout?: NativeReceiverSlots;
  readonly numbers?: NativeNumberSlots;
  readonly get: number;
}

type PropertyReadSlots = ReadSlots | (ReadSlots & { readonly guard: number; readonly normalize: number });

const slotsByTypes = new WeakMap<readonly TypeDef[], PropertyReadSlots>();
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const local = (index: number): PlainInstr => ({ op: "local.get", index });
const global = (index: number): PlainInstr => ({ op: "global.get", index });
const constant = (value: number): PlainInstr => ({ op: "i32.const", value });

/** Only the finalized presentation can supply the native contracts and private normalizer. */
export function registerPropertyReadSlots(types: readonly TypeDef[], slots: PropertyReadSlots): void {
  slotsByTypes.set(types, slots);
}

export function copyPropertyReadSlots(original: readonly TypeDef[], copy: readonly TypeDef[]): void {
  const slots = slotsByTypes.get(original);
  if (slots) registerPropertyReadSlots(copy, slots);
}

/** Move the source read's receiver selection behind the ordinary data-descriptor fast path. */
export function fusePropertyReads<M extends PhysicalModuleStorage<NeutralInstr>>(
  original: M,
  lifted: M,
  training?: PropertyReadTrainingRequest<M>,
  finalize: (mod: M) => M = (mod) => mod,
): M {
  const slots = slotsByTypes.get(original.types);
  const { module: closed, sloppyReceiver } = foldSloppyReceivers(lifted, slots);
  const withoutSites = (mod: M = closed) => shareLocalsAndProfile(finalize(mod), training);
  if (!slots || closed.imports.length) return withoutSites();

  const entries = indexPhysicalTypes(closed.types).entries;
  const signature = (index: number) => {
    const fn = closed.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  const getter = closed.functions[slots.get]!;
  const getterType = signature(slots.get);
  if (
    getterType?.params.length !== 3 ||
    getterType.params.some((param) => param.kind !== "anyref") ||
    getterType.results.length !== 1 ||
    getterType.results[0]?.kind !== "anyref"
  )
    return withoutSites();

  // A direct Get retains its receiver and needs no normalization or diagnostic table.
  const receiverReads = (mod: M, layout: NativeReceiverSlots | undefined, fused?: number) =>
    layout && !layout.recordsOnly
      ? specializeReceiverReads(mod, layout, { get: slots.get, fused }, rewriteChildren)
      : undefined;
  const direct = (layout: NativeReceiverSlots | undefined) => {
    const consumed =
      slots.numbers && slots.probes?.length
        ? fusePropertyConsumers(closed, slots.numbers, slots.probes, layout?.object, rewriteChildren)
        : closed;
    return withoutSites(
      specializeCursorGuards(receiverReads(consumed, layout)?.module ?? consumed, layout, rewriteChildren),
    );
  };
  if (!("guard" in slots)) return direct(slots.receiverLayout);

  const normalizeType = signature(slots.normalize);
  const message = normalizeType?.params[1];
  const otherMessage = normalizeType?.params[2];
  if (
    normalizeType?.params.length !== 3 ||
    normalizeType.params[0]?.kind !== "anyref" ||
    normalizeType.results.length !== 1 ||
    normalizeType.results[0]?.kind !== "anyref" ||
    message?.kind !== "ref_null" ||
    otherMessage?.kind !== "ref_null" ||
    message.typeIdx !== otherMessage.typeIdx
  )
    return withoutSites();

  const [fast, ...slow] = getter.body;
  const guardBody = closed.functions[slots.guard]?.body;
  const [guardInput, objectTest] = guardBody ?? [];
  if (
    guardInput?.op !== "local.get" ||
    guardInput.index !== 0 ||
    objectTest?.op !== "object.is" ||
    guardBody?.length !== 2 ||
    fast?.op !== "block"
  )
    return withoutSites();

  // The hinted read exits its block before looking at properties unless its input is ordinary.
  const [, , , realmMiss, base, stash, test, invert, objectMiss] = fast.body;
  if (
    realmMiss?.op !== "br_if" ||
    realmMiss.depth !== 0 ||
    base?.op !== "local.get" ||
    base.index !== 0 ||
    stash?.op !== "local.tee" ||
    test?.op !== "object.is" ||
    test.type !== objectTest.type ||
    invert?.op !== "i32.eqz" ||
    objectMiss?.op !== "br_if" ||
    objectMiss.depth !== 0
  )
    return withoutSites();

  let fastUsesReceiver = false;
  walkInstructionDag<NeutralInstr>([fast], (op) => {
    if (isLocalAccess(op) && op.index === 2) fastUsesReceiver = true;
  });
  if (fastUsesReceiver) return withoutSites();

  const helper = closed.functions.length;
  const tableType = entries.length;
  const table = closed.globals.length;
  const diagnosticSlots: NeutralInstr[] = [];
  const pairs = new Map<number, Map<number, number>>();
  const isCall = directCallMatcher(closed);
  const isGlobal = (op: NeutralInstr | undefined) => op?.op === "global.get" && !closed.globals[op.index]?.mutable;
  const diagnosticSlot = (undefinedMessage: number, nullMessage: number) => {
    let second = pairs.get(undefinedMessage);
    if (!second) pairs.set(undefinedMessage, (second = new Map()));
    const existing = second.get(nullMessage);
    if (existing !== undefined) return existing;
    const index = diagnosticSlots.length;
    second.set(nullMessage, index);
    diagnosticSlots.push(global(undefinedMessage), global(nullMessage));
    return index;
  };
  const owners = training && new Set<number>();
  const functions = closed.functions.map((fn, functionIndex) => {
    const reads = new Map<number, number>();
    let containsGuard = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "local.get") reads.set(op.index, (reads.get(op.index) ?? 0) + 1);
      if (isCall(op, slots.guard)) containsGuard = true;
    });
    if (!containsGuard) return fn;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const rewrite = (ops: NeutralInstr[]): NeutralInstr[] => {
      const existing = memo.get(ops);
      if (existing) return existing;
      const result: NeutralInstr[] = [];
      memo.set(ops, result);
      for (let cursor = 0; cursor < ops.length; cursor++) {
        const op = ops[cursor]!;
        const guard = ops[cursor + 1];
        const branch = ops[cursor + 2];
        const key = ops[cursor + 3];
        const receiver = ops[cursor + 4];
        const get = ops[cursor + 5];
        if (
          op.op === "local.get" &&
          isCall(guard, slots.guard) &&
          branch?.op === "if" &&
          branch.blockType.kind === "val" &&
          branch.blockType.type.kind === "anyref" &&
          branch.then.length === 1 &&
          branch.then[0]?.op === "local.get" &&
          branch.then[0].index === op.index &&
          branch.else?.length === 6 &&
          (key?.op === "local.get" || isGlobal(key)) &&
          receiver?.op === "local.get" &&
          receiver.index === op.index &&
          isCall(get, slots.get)
        ) {
          const [raw, undef, nil, normalize, store, read] = branch.else;
          if (
            raw?.op === "local.get" &&
            raw.index === op.index &&
            undef?.op === "global.get" &&
            isGlobal(undef) &&
            nil?.op === "global.get" &&
            isGlobal(nil) &&
            isCall(normalize, slots.normalize) &&
            store?.op === "local.set" &&
            read?.op === "local.get" &&
            read.index === store.index &&
            reads.get(read.index) === 1 &&
            (key?.op !== "local.get" || key.index !== store.index) &&
            diagnosticSlots.length < 4096
          ) {
            owners?.add(functionIndex);
            const index = diagnosticSlot(undef.index, nil.index);
            result.push(op, key!, constant(index), { ...get, funcIdx: helper });
            cursor += 5;
            continue;
          }
        }
        result.push(rewriteChildren(op, rewrite));
      }
      return result;
    };
    return { ...fn, body: rewrite(fn.body) };
  });
  const layout =
    slots.receiverLayout && objectTest.type === slots.receiverLayout.object
      ? { ...slots.receiverLayout, sloppyReceiver }
      : undefined;
  if (!diagnosticSlots.length) return direct(layout);

  // Parameter two carries the diagnostic index. Its former receiver moves to the first local.
  const shift = (ops: NeutralInstr[]): NeutralInstr[] =>
    ops.map((op) => (isLocalAccess(op) && op.index >= 2 ? { ...op, index: op.index + 1 } : rewriteChildren(op, shift)));
  const readMessage = (offset: number): NeutralInstr[] => [
    global(table),
    local(2),
    ...(offset ? [constant(offset), { op: "i32.add" } as const] : []),
    { op: "sequence.get", type: tableType },
  ];
  functions.push({
    name: "__get_with_property_read_base",
    typeIdx: tableType + 1,
    locals: [{ name: "originalReceiver", type: anyref }, ...getter.locals],
    body: [
      ...shift([fast]),
      local(0),
      { op: "local.set", index: 3 },
      local(0),
      objectTest,
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          local(0),
          ...readMessage(0),
          ...readMessage(1),
          { op: "call", funcIdx: slots.normalize },
          { op: "local.set", index: 0 },
          // The selected base can now have an own data hit. Keep the receiver in local 3.
          ...shift(normalizedOwnRead(fast, getter)),
        ],
      },
      ...shift(slow),
    ],
    exported: false,
  });
  const emitted = {
    ...closed,
    functions,
    types: [
      ...closed.types,
      { kind: "array", name: "PropertyReadMessages", element: message, mutable: false },
      { kind: "func", params: [anyref, anyref, i32], results: [anyref] },
    ],
    globals: [
      ...closed.globals,
      {
        name: "propertyReadMessages",
        type: { kind: "ref", typeIdx: tableType },
        mutable: false,
        init: [...diagnosticSlots, { op: "sequence.new_fixed", type: tableType, length: diagnosticSlots.length }],
      },
    ],
  } satisfies M;
  const getters = [slots.get, helper, ...(slots.probes ?? [])];
  const consumed = slots.numbers
    ? fusePropertyConsumers(emitted, slots.numbers, getters, objectTest.type, rewriteChildren)
    : emitted;
  // Fingerprint the actual uninstrumented module. Only the remaining original
  // owners contribute profiling sites, never the appended layout helpers.
  const receivers = receiverReads(consumed, layout, helper);
  const fused = receivers?.module ?? consumed;
  const result = layout?.records
    ? compactRecords(fused, layout, slots.get, helper, fast, rewriteChildren)
    : { module: fused, fast, accessSites: undefined };
  const bound = receivers ? receivers.bindFields(result.module) : result.module;
  const fields =
    receivers && layout?.fieldTest ? fuseFieldTests(bound, layout, layout.fieldTest, helper, rewriteChildren) : bound;
  const accesses = result.accessSites?.(fields) ?? fields;
  const complete = finalize(specializeCursorGuards(accesses, layout, rewriteChildren));
  const moved = receivers && passReceiverArguments(complete, receivers.argumentsLayout);
  // Training fingerprints the same module as plain emission. Move the
  // original sites off adapters, then cover each actual copy independently.
  if (owners && moved) {
    for (const [original, body] of moved.entries) if (owners.delete(original)) owners.add(body);
    for (const [wrapper, body] of moved.inlined) if (owners.has(body)) owners.add(wrapper);
  }
  return shareLocalsAndProfile(
    complete,
    training,
    owners && { fast: result.fast, getter, helper, owners, rewriteChildren },
  );
}
