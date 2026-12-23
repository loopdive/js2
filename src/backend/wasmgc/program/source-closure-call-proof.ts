// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { EQ_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { StructTypeDef, TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, physicalTypeDefinition } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { addPrototypeRetirement } from "./compact-record-parents.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const i32 = { kind: "i32" } as const;
const test = (typeIdx: number): Instr => ({ op: "ref.test", typeIdx });
const cast = (typeIdx: number): Instr => ({ op: "ref.cast", typeIdx });
const field = (typeIdx: number, fieldIdx: number): Instr => ({ op: "struct.get", typeIdx, fieldIdx });
const eqz: Instr = { op: "i32.eqz" };
const isNull: Instr = { op: "ref.is_null" };
const miss: Instr = { op: "br_if", depth: 0 };
const eq: Instr = { op: "ref.eq" };
const global = (index: number): Instr => ({ op: "global.get", index });
const put = (index: number): Instr => ({ op: "global.set", index });
const nil = (typeIdx: number): Instr => ({ op: "ref.null", typeIdx });
const nullable = (typeIdx: number) => ({ kind: "ref_null" as const, typeIdx });
const isMiss = (op: Instr | undefined) => op?.op === "br_if" && op.depth === 0;
const objectField = (op: Instr | undefined, slots: NativeReceiverSlots, key: number) =>
  op?.op === "struct.get" && op.typeIdx === slots.object && op.fieldIdx === key;
const isGet = (op: Instr | undefined, index?: number): op is Extract<Instr, { op: "local.get" }> =>
  op?.op === "local.get" && (index === undefined || index === op.index);

/** The linked closure probe runs a bounded own-absence guard before inspecting
 * Function.prototype. Match its key and the still-live owner at that boundary. */
function absenceWindow(body: Instr[], slots: NativeReceiverSlots) {
  const block = body[0];
  if (block?.op !== "block" || block.blockType.kind !== "empty") return;
  const ops = block.body;
  const bagRead = ops.findIndex((op, index) => {
    const objectTest = ops[index + 2];
    return (
      op.op === "struct.get" &&
      op.fieldIdx === CLOSURE_BAG_FIELD_IDX &&
      ops[index + 1]?.op === "local.tee" &&
      objectTest?.op === "ref.test" &&
      objectTest.typeIdx === slots.object
    );
  });
  const bag = ops[bagRead + 1];
  if (bagRead < 0 || bag?.op !== "local.tee") return;
  const at = ops.findIndex(
    (op, index) =>
      index > bagRead &&
      op.op === "struct.get" &&
      op.typeIdx === slots.hashedString &&
      op.fieldIdx === HASHED_STRING_HASH_FIELD,
  );
  const [key, castKey, , saveHash, zero, decline, hash, saveProbe, search] = ops.slice(at - 2, at + 7);
  if (
    at < 2 ||
    !isGet(key) ||
    castKey?.op !== "ref.cast" ||
    castKey.typeIdx !== slots.hashedString ||
    saveHash?.op !== "local.tee" ||
    zero?.op !== "i32.eqz" ||
    decline?.op !== "br_if" ||
    decline.depth !== 0 ||
    !isGet(hash, saveHash.index) ||
    saveProbe?.op !== "local.set" ||
    search?.op !== "block" ||
    search.blockType.kind !== "empty" ||
    search.body.at(-1)?.op !== "br_if"
  )
    return;
  const start = at - 2,
    end = at + 7;
  if (
    ops
      .slice(bagRead + 2, start)
      .some(
        (op) =>
          op.op === "call" ||
          op.op === "call_ref" ||
          ((op.op === "local.tee" || op.op === "local.set") && op.index === bag.index),
      )
  )
    return;
  return { block, start, end, bagRead, bag: bag.index, key: key.index };
}

function ownTableWindow(ops: Instr[], start: number, bag: number, slots: NativeReceiverSlots) {
  for (let at = start - 10; at >= 0; at--) {
    const [base, asObject, props, save, nil, noMap, map, length, zero, empty] = ops.slice(at, at + 10);
    if (
      isGet(base, bag) &&
      asObject?.op === "ref.cast" &&
      asObject.typeIdx === slots.object &&
      objectField(props, slots, OBJECT_FIELD.props) &&
      save?.op === "local.tee" &&
      nil?.op === "ref.is_null" &&
      isMiss(noMap) &&
      isGet(map, save.index) &&
      length?.op === "array.len" &&
      zero?.op === "i32.eqz" &&
      isMiss(empty) &&
      // The generator / heritage tests between the two windows must not
      // observe the saved map or otherwise change the checked receiver.
      ops
        .slice(at + 10, start)
        .every(
          (op) =>
            (op.op === "local.get" && op.index !== save.index) ||
            op.op === "i32.const" ||
            op.op === "struct.get" ||
            op.op === "ref.cast" ||
            op.op === "ref.test" ||
            op.op === "i32.and" ||
            isMiss(op),
        )
    )
      return { at, end: at + 10 };
  }
}

/** The linked parent read returns only after its exact own-key/data check.
 * Cache that descriptor on success, paired with the current singleton's
 * storage bag, and still read its flags and value on every hit. */
function installParentProbe(
  mod: PhysicalModuleStorage,
  slots: NativeReceiverSlots,
  suffix: Instr[],
  eligible: number,
  retire: number | undefined,
) {
  if (retire === undefined) return { slow: suffix };
  const read = suffix.at(-1);
  const mapAt = suffix.length - 5;
  const [base, asObject, props, map] = suffix.slice(mapAt, -1);
  if (
    read?.op !== "block" ||
    read.blockType.kind !== "empty" ||
    !isGet(base) ||
    asObject?.op !== "ref.cast" ||
    asObject.typeIdx !== slots.object ||
    !objectField(props, slots, OBJECT_FIELD.props) ||
    map?.op !== "local.set"
  )
    return { slow: suffix };
  const [entry, nonnull, current, ret] = read.body.slice(-4);
  if (
    !isGet(entry) ||
    nonnull?.op !== "ref.as_non_null" ||
    current?.op !== "struct.get" ||
    current.typeIdx !== slots.propEntry ||
    current.fieldIdx !== PROP_ENTRY_FIELD.value ||
    ret?.op !== "return" ||
    read.body.some(
      (op) =>
        op.op === "call" ||
        op.op === "call_ref" ||
        ((op.op === "local.set" || op.op === "local.tee") && op.index === base.index),
    )
  )
    return { slow: suffix };
  const owner = mod.globals.length;
  const cell = owner + 1;
  mod.globals.push(
    { name: "sourceCallParent", type: nullable(slots.object), mutable: true, init: [nil(slots.object)] },
    { name: "sourceCallDescriptor", type: nullable(slots.propEntry), mutable: true, init: [nil(slots.propEntry)] },
  );
  const clear = [nil(slots.propEntry), put(cell), nil(slots.object), put(owner)];
  addPrototypeRetirement(mod.functions, slots, retire, [get(0), global(owner), eq], clear, rewriteChildren);
  const hit: Instr = {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      get(eligible),
      eqz,
      { op: "br_if", depth: 0 },
      get(base.index),
      cast(slots.object),
      global(owner),
      eq,
      eqz,
      { op: "br_if", depth: 0 },
      global(cell),
      tee(entry.index),
      isNull,
      { op: "br_if", depth: 0 },
      ...maskOwnDataEntryFlags(slots.propEntry, entry.index),
      { op: "br_if", depth: 0 },
      entry,
      nonnull,
      current,
      ret,
    ],
  };
  const remember = ifEmpty([get(base.index), cast(slots.object), put(owner), get(entry.index), put(cell)]);
  const slow = [
    ...suffix.slice(0, mapAt),
    hit,
    ...suffix.slice(mapAt, -1),
    { ...read, body: [...read.body.slice(0, -4), get(eligible), remember, entry, nonnull, current, ret] },
  ];
  const [singleton, bagRead, save, object, notObject, noObject, bag, asBag, bagFlags, mask, masked, exotic] =
    suffix.slice(0, mapAt);
  if (
    mapAt !== 12 ||
    singleton?.op !== "global.get" ||
    bagRead?.op !== "struct.get" ||
    bagRead.fieldIdx !== CLOSURE_BAG_FIELD_IDX ||
    save?.op !== "local.tee" ||
    save.index !== base.index ||
    object?.op !== "ref.test" ||
    object.typeIdx !== slots.object ||
    notObject?.op !== "i32.eqz" ||
    !isMiss(noObject) ||
    !isGet(bag, base.index) ||
    asBag?.op !== "ref.cast" ||
    asBag.typeIdx !== slots.object ||
    !objectField(bagFlags, slots, OBJECT_FIELD.flags) ||
    mask?.op !== "i32.const" ||
    masked?.op !== "i32.and" ||
    !isMiss(exotic)
  )
    return { slow };
  // Publication stores the proven parent before the cell, and retirement
  // clears the cell before the parent. A null bag cannot match a live cell.
  const parentBag = eligible + 1;
  const parentEntry = eligible + 2;
  const parentOwner = eligible + 3;
  const closureType = indexPhysicalTypes(mod.types).entries[bagRead.typeIdx]?.definition;
  const closure = closureType?.kind === "sub" ? closureType.type : closureType;
  const staticallyEq = closure?.kind === "struct" && closure.fields[CLOSURE_BAG_FIELD_IDX]?.type.kind === "eqref";
  const sameParent: Instr[] = staticallyEq
    ? [singleton, bagRead, get(parentOwner), eq]
    : [
        singleton,
        bagRead,
        set(parentBag),
        get(parentBag),
        { op: "ref.test_null.eq" },
        // Closed eqref projection folds this exact nullable comparison.
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [get(parentBag), { op: "ref.cast_null", typeIdx: EQ_HEAP_TYPE }, get(parentOwner), eq],
          else: [n(0)],
        },
      ];
  const warm: Instr[] = [
    global(cell),
    tee(parentEntry),
    isNull,
    miss,
    global(owner),
    set(parentOwner),
    ...sameParent,
    eqz,
    miss,
    get(parentOwner),
    bagFlags!,
    mask,
    masked,
    miss,
    ...maskOwnDataEntryFlags(slots.propEntry, parentEntry),
    miss,
    get(parentEntry),
    nonnull,
    current,
    ret,
  ];
  return { slow, warm };
}

interface MarkedBag {
  readonly typeIdx: number;
  readonly fieldIdx: number;
  readonly types: TypeDef[];
  readonly initialize: Instr[];
}

/** The bag type `definition` with a trailing flag, 0 in a new bag, for the `call` proven absent from it. */
const withCallAbsent = (definition: StructTypeDef): StructTypeDef => ({
  ...definition,
  fields: [...definition.fields, { name: "callAbsent", type: i32, mutable: true }],
});

/** Whether the initializer's bag, pushed before `at`, is saved and becomes its closure's. */
const publishesBag = (init: readonly Instr[], at: number) => {
  const [save, publish] = init.slice(at, at + 2);
  return save?.op === "local.tee" && publish?.op === "struct.set" && publish.fieldIdx === CLOSURE_BAG_FIELD_IDX;
};

/** The plain ordinary bag `createNull` makes, as a new subtype of its own. */
function markedPlainBag(
  mod: PhysicalModuleStorage,
  slots: NativeReceiverSlots,
  object: StructTypeDef,
  init: readonly Instr[],
  createNull: number,
): MarkedBag | undefined {
  const match = directCallMatcher(mod);
  const at = init.findIndex((op) => match(op, createNull));
  const factory = mod.functions[createNull]!;
  const allocation = factory.body.at(-1);
  if (at < 0 || factory.locals.length || allocation?.op !== "struct.new" || allocation.typeIdx !== slots.object) return;
  if (!publishesBag(init, at + 1)) return;
  const typeIdx = indexPhysicalTypes(mod.types).entries.length;
  const bag = { ...object, name: "$SourceCallBag", superTypeIdx: slots.object, final: true };
  return {
    typeIdx,
    fieldIdx: object.fields.length,
    types: [...mod.types, withCallAbsent(bag)],
    initialize: [
      ...init.slice(0, at),
      ...factory.body.slice(0, -1),
      n(0),
      { op: "struct.new", typeIdx },
      ...init.slice(at + 1),
    ],
  };
}

/** (#8327) The bag that keeps a function's text. Its initializer alone makes one, so the type itself takes the flag. */
function markedTextBag(mod: PhysicalModuleStorage, init: readonly Instr[], typeIdx: number): MarkedBag | undefined {
  const at = init.findIndex((op) => op.op === "struct.new" && op.typeIdx === typeIdx);
  const definition = physicalTypeDefinition(mod.types, typeIdx);
  if (at < 0 || !publishesBag(init, at + 1) || definition?.kind !== "struct") return;
  return {
    typeIdx,
    fieldIdx: definition.fields.length,
    types: mod.types.map((type) => (type === definition ? withCallAbsent(definition) : type)),
    initialize: [...init.slice(0, at), n(0), ...init.slice(at)],
  };
}

/** A scalar on the actual source bag remembers absence, never the closure or
 * prototype values. The initializer installs it only on new bags. */
export function installSourceClosureCallProof(
  mod: PhysicalModuleStorage,
  slots: NativeReceiverSlots,
  object: StructTypeDef,
  retireParent?: number,
): void {
  const site = slots.sourceCallProbe;
  if (!site || !literalPropertyKey(mod.globals[site.callKey], slots.hashedString)) return;
  const init = mod.functions[site.initFunction]!;
  const probe = mod.functions[site.probe]!;
  const marked =
    site.sourceBag === undefined
      ? markedPlainBag(mod, slots, object, init.body, site.createNull)
      : markedTextBag(mod, init.body, site.sourceBag);
  const window = absenceWindow(probe.body, slots);
  const insert = mod.functions[slots.insert];
  if (!marked || !window || !insert) return;
  const { typeIdx, fieldIdx, types } = marked;
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  if (ids.indexOf(ids[typeIdx]!) !== ids.lastIndexOf(ids[typeIdx]!)) return;
  const clear = ifEmpty([get(0), cast(typeIdx), n(0), { op: "struct.set", typeIdx, fieldIdx }]);
  let writes = 0;
  let ownerChanged = false;
  walkInstructionDag(insert.body, (op) => {
    if (op.op === "array.set" && op.typeIdx === slots.propMap) writes++;
    if ((op.op === "local.tee" || op.op === "local.set") && op.index === 0) ownerChanged = true;
  });
  if (writes !== 1 || ownerChanged) return;
  const memo = new WeakMap<Instr[], Instr[]>();
  const retire = (ops: Instr[]): Instr[] => {
    const found = memo.get(ops);
    if (found) return found;
    const updated: Instr[] = [];
    memo.set(ops, updated);
    for (const op of ops) {
      // Only a new key can break an absence proof. Rehash and tombstones
      // retain or remove existing keys, and descriptor payload writes do not add one.
      if (op.op === "array.set" && op.typeIdx === slots.propMap) updated.push(get(0), test(typeIdx), clear);
      updated.push(rewriteChildren(op, retire));
    }
    return updated;
  };
  const { block, start, end, bagRead, bag, key } = window;
  const sourceProof = indexPhysicalTypes(mod.types).entries[probe.typeIdx]?.definition;
  if (sourceProof?.kind !== "func") return;
  const eligible = sourceProof.params.length + probe.locals.length;
  const own = ownTableWindow(block.body, start, bag, slots);
  const prefix = own
    ? [...block.body.slice(0, own.at), ...block.body.slice(own.end, start)]
    : block.body.slice(0, start);
  const slow = [...(own ? block.body.slice(own.at, own.end) : []), ...block.body.slice(start, end)];
  const parent = installParentProbe(mod, slots, block.body.slice(end), eligible, retireParent);
  const bagChecks = prefix.slice(bagRead + 2);
  const sourceFlags: Instr[] = [];
  let at = 3;
  let previousMask: { index: number; value: number } | undefined;
  while (at < bagChecks.length) {
    const [base, type, field, mask, masked, decline] = bagChecks.slice(at, at + 6);
    if (!isGet(base, bag)) break;
    if (type?.op === "ref.test" && isMiss(field)) {
      sourceFlags.push(base, type, field!);
      previousMask = undefined;
      at += 3;
    } else if (
      type?.op === "ref.cast" &&
      type.typeIdx === slots.object &&
      objectField(field, slots, OBJECT_FIELD.flags) &&
      mask?.op === "i32.const" &&
      masked?.op === "i32.and" &&
      isMiss(decline)
    ) {
      if (previousMask) {
        previousMask.value |= mask.value;
        sourceFlags[previousMask.index] = { ...mask, value: previousMask.value };
      } else {
        previousMask = { index: sourceFlags.length + 3, value: mask.value };
        sourceFlags.push(base, type, field!, mask, masked, decline!);
      }
      at += 6;
    } else break;
  }
  const objectTest = bagChecks[0];
  const warm: Instr[] =
    parent.warm &&
    objectTest?.op === "ref.test" &&
    objectTest.typeIdx === slots.object &&
    bagChecks[1]?.op === "i32.eqz" &&
    isMiss(bagChecks[2]) &&
    at === bagChecks.length
      ? [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              get(bag),
              test(typeIdx),
              eqz,
              miss,
              get(bag),
              cast(typeIdx),
              field(typeIdx, fieldIdx),
              eqz,
              miss,
              get(key),
              cast(EQ_HEAP_TYPE),
              global(site.callKey),
              eq,
              eqz,
              miss,
              ...sourceFlags,
              ...parent.warm,
            ],
          },
        ]
      : [];
  const guarded: Instr[] = [
    get(bag),
    test(typeIdx),
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [get(key), cast(EQ_HEAP_TYPE), { op: "global.get", index: site.callKey }, { op: "ref.eq" }],
      else: [n(0)],
    },
    { op: "local.tee", index: eligible },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [get(bag), cast(typeIdx), field(typeIdx, fieldIdx)],
      else: [n(0)],
    },
    eqz,
    ifEmpty([
      ...slow.map(
        (op): Instr =>
          op.op === "br_if"
            ? { ...op, depth: 1 }
            : {
                ...op,
                ...(op.op === "block" && {
                  body: op.body.map(
                    (step): Instr => (step.op === "br_if" && step.depth === 1 ? { ...step, depth: 2 } : step),
                  ),
                }),
              },
      ),
      get(eligible),
      ifEmpty([get(bag), cast(typeIdx), n(1), { op: "struct.set", typeIdx, fieldIdx }]),
    ]),
  ];
  mod.types.splice(0, mod.types.length, ...types);
  mod.functions[site.initFunction] = { ...init, body: marked.initialize };
  mod.functions[slots.insert] = { ...insert, body: retire(insert.body) };
  mod.functions[site.probe] = {
    ...probe,
    locals: [
      ...probe.locals,
      { name: "callBagEligible", type: i32 },
      ...(warm.length
        ? [
            { name: "callParentBag", type: { kind: "anyref" } as const },
            { name: "callParentEntry", type: nullable(slots.propEntry) },
            { name: "callParentOwner", type: nullable(slots.object) },
          ]
        : []),
    ],
    body: [
      {
        ...block,
        body: [...prefix.slice(0, bagRead + 2), ...warm, ...prefix.slice(bagRead + 2), ...guarded, ...parent.slow],
      },
      ...probe.body.slice(1),
    ],
  };
}
