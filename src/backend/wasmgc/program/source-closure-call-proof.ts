// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectIs,
  objectAs,
  recordGet,
  globalGet,
  globalSet,
  objectNull,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { maskOwnDataEntryFlags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import { oneBlockDeeper } from "../../../wasm/model/branch-targets.js";
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef, TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes, physicalTypeDefinition } from "../../../wasm/physical/type-layout.js";
import { seek } from "../../../wasm/physical/code-columns.js";
import { projectionRewriter } from "./closed-projection.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { addPrototypeRetirement } from "./compact-record-parents.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { adjacentLiteralKey, literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const i32 = { kind: "i32" } as const;
const eqz: NeutralInstr = { op: "i32.eqz" };
const isNull: NeutralInstr = { op: "object.is_null" };
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eq: NeutralInstr = { op: "object.same" };
const isMiss = (op: NeutralInstr | undefined) => op?.op === "br_if" && op.depth === 0;
const objectField = (op: NeutralInstr | undefined, slots: NativeReceiverSlots, key: number) =>
  op?.op === "record.get" && op.type === slots.object && op.field === key;
const isGet = (op: NeutralInstr | undefined, index?: number): op is Extract<NeutralInstr, { op: "local.get" }> =>
  op?.op === "local.get" && (index === undefined || index === op.index);

/** The linked closure probe runs a bounded own-absence guard before inspecting
 * Function.prototype. Match its key and the still-live owner at that boundary. */
function absenceWindow(body: NeutralInstr[], slots: NativeReceiverSlots) {
  const block = body[0];
  if (block?.op !== "block" || block.blockType.kind !== "empty") return;
  const ops = block.body;
  const bagRead = ops.findIndex((op, index) => {
    const objectTest = ops[index + 2];
    return (
      op.op === "record.get" &&
      op.field === CLOSURE_BAG_FIELD_IDX &&
      ops[index + 1]?.op === "local.tee" &&
      objectTest?.op === "object.is" &&
      objectTest.type === slots.object
    );
  });
  const bag = ops[bagRead + 1];
  if (bagRead < 0 || bag?.op !== "local.tee") return;
  const at = ops.findIndex(
    (op, index) =>
      index > bagRead &&
      op.op === "record.get" &&
      op.type === slots.hashedString &&
      op.field === HASHED_STRING_HASH_FIELD,
  );
  const [key, castKey, , saveHash, zero, decline, hash, saveProbe, search] = ops.slice(at - 2, at + 7);
  if (
    at < 2 ||
    !isGet(key) ||
    castKey?.op !== "object.as" ||
    castKey.nullable ||
    castKey.type !== slots.hashedString ||
    saveHash?.op !== "local.tee" ||
    zero?.op !== "i32.eqz" ||
    decline?.op !== "br_if" ||
    decline.depth !== 0 ||
    !isGet(hash, saveHash.index) ||
    saveProbe?.op !== "local.set" ||
    search?.op !== "block" ||
    search.blockType.kind !== "empty" ||
    search.body.at(-1)?.op !== "loop"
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
          op.op === "function.call" ||
          ((op.op === "local.tee" || op.op === "local.set") && op.index === bag.index),
      )
  )
    return;
  return { block, start, end, bagRead, bag: bag.index, key: key.index };
}

function ownTableWindow(ops: NeutralInstr[], start: number, bag: number, slots: NativeReceiverSlots) {
  for (let at = start - 10; at >= 0; at--) {
    const [base, asObject, props, save, nil, noMap, map, length, zero, empty] = ops.slice(at, at + 10);
    if (
      isGet(base, bag) &&
      asObject?.op === "object.as" &&
      !asObject.nullable &&
      asObject.type === slots.object &&
      objectField(props, slots, OBJECT_FIELD.props) &&
      save?.op === "local.tee" &&
      nil?.op === "object.is_null" &&
      isMiss(noMap) &&
      isGet(map, save.index) &&
      length?.op === "sequence.length" &&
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
            op.op === "record.get" ||
            (op.op === "object.as" && !op.nullable) ||
            op.op === "object.is" ||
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
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  suffix: NeutralInstr[],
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
    asObject?.op !== "object.as" ||
    asObject.nullable ||
    asObject.type !== slots.object ||
    !objectField(props, slots, OBJECT_FIELD.props) ||
    map?.op !== "local.set"
  )
    return { slow: suffix };
  const [entry, nonnull, current, ret] = read.body.slice(-4);
  if (
    !isGet(entry) ||
    nonnull?.op !== "object.non_null" ||
    current?.op !== "record.get" ||
    current.type !== slots.propEntry ||
    current.field !== PROP_ENTRY_FIELD.value ||
    ret?.op !== "return" ||
    read.body.some(
      (op) =>
        op.op === "call" ||
        op.op === "function.call" ||
        ((op.op === "local.set" || op.op === "local.tee") && op.index === base.index),
    )
  )
    return { slow: suffix };
  const owner = mod.globals.length;
  const cell = owner + 1;
  mod.globals.push(
    { name: "sourceCallParent", type: nullableRef(slots.object), mutable: true, init: [objectNull(slots.object)] },
    {
      name: "sourceCallDescriptor",
      type: nullableRef(slots.propEntry),
      mutable: true,
      init: [objectNull(slots.propEntry)],
    },
  );
  const clear = [objectNull(slots.propEntry), globalSet(cell), objectNull(slots.object), globalSet(owner)];
  addPrototypeRetirement(mod.functions, slots, retire, [get(0), globalGet(owner), eq], clear, rewriteChildren);
  const hit: NeutralInstr = {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      get(eligible),
      eqz,
      { op: "br_if", depth: 0 },
      get(base.index),
      objectAs(slots.object),
      globalGet(owner),
      eq,
      eqz,
      { op: "br_if", depth: 0 },
      globalGet(cell),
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
  const remember = ifEmpty([
    get(base.index),
    objectAs(slots.object),
    globalSet(owner),
    get(entry.index),
    globalSet(cell),
  ]);
  const slow = [
    ...suffix.slice(0, mapAt),
    hit,
    ...suffix.slice(mapAt, -1),
    { ...read, body: [...read.body.slice(0, -4), get(eligible), remember, entry, nonnull, current, ret] },
  ];
  const [singleton, bagRead, save, object, notObject, noObject] = suffix.slice(0, mapAt);
  if (
    mapAt !== 6 ||
    singleton?.op !== "global.get" ||
    bagRead?.op !== "record.get" ||
    bagRead.field !== CLOSURE_BAG_FIELD_IDX ||
    save?.op !== "local.tee" ||
    save.index !== base.index ||
    object?.op !== "object.is" ||
    object.type !== slots.object ||
    notObject?.op !== "i32.eqz" ||
    !isMiss(noObject)
  )
    return { slow };
  // Publication stores the proven parent before the cell, and retirement
  // clears the cell before the parent. A null bag cannot match a live cell.
  const parentBag = eligible + 1;
  const parentEntry = eligible + 2;
  const parentOwner = eligible + 3;
  const closureType = indexPhysicalTypes(mod.types).entries[bagRead.type]?.definition;
  const closure = closureType?.kind === "sub" ? closureType.type : closureType;
  const staticallyEq = closure?.kind === "struct" && closure.fields[CLOSURE_BAG_FIELD_IDX]?.type.kind === "eqref";
  const sameParent: NeutralInstr[] = staticallyEq
    ? [singleton, bagRead, get(parentOwner), eq]
    : [
        singleton,
        bagRead,
        set(parentBag),
        get(parentBag),
        { op: "object.is", type: COMPARABLE_OBJECT, nullable: true },
        // Closed eqref projection folds this exact nullable comparison.
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [get(parentBag), { op: "object.as", type: COMPARABLE_OBJECT, nullable: true }, get(parentOwner), eq],
          else: [n(0)],
        },
      ];
  const warm: NeutralInstr[] = [
    globalGet(cell),
    tee(parentEntry),
    isNull,
    miss,
    globalGet(owner),
    set(parentOwner),
    ...sameParent,
    eqz,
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
  readonly initialize: NeutralInstr[];
}

/** The bag type `definition` with a trailing flag, 0 in a new bag, for the `call` proven absent from it. */
const withCallAbsent = (definition: StructTypeDef): StructTypeDef => ({
  ...definition,
  fields: [...definition.fields, { name: "callAbsent", type: i32, mutable: true }],
});

/** Whether the initializer's bag, pushed before `at`, is saved and becomes its closure's. */
const publishesBag = (init: readonly NeutralInstr[], at: number) => {
  const [save, publish] = init.slice(at, at + 2);
  return save?.op === "local.tee" && publish?.op === "record.set" && publish.field === CLOSURE_BAG_FIELD_IDX;
};

/** The plain ordinary bag `createNull` makes, as a new subtype of its own. */
function markedPlainBag(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  object: StructTypeDef,
  init: readonly NeutralInstr[],
  createNull: number,
): MarkedBag | undefined {
  const match = directCallMatcher(mod);
  const at = init.findIndex((op) => match(op, createNull));
  const factory = mod.functions[createNull]!;
  const allocation = factory.body.at(-1);
  if (at < 0 || factory.locals.length || allocation?.op !== "record.new" || allocation.type !== slots.object) return;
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
      { op: "record.new", type: typeIdx },
      ...init.slice(at + 1),
    ],
  };
}

/** (#8327) The bag that keeps a function's text. Its initializer alone makes one, so the type itself takes the flag. */
function markedTextBag(
  mod: PhysicalModuleStorage<NeutralInstr>,
  init: readonly NeutralInstr[],
  typeIdx: number,
): MarkedBag | undefined {
  const at = init.findIndex((op) => op.op === "record.new" && op.type === typeIdx);
  const definition = physicalTypeDefinition(mod.types, typeIdx);
  if (at < 0 || !publishesBag(init, at + 1) || definition?.kind !== "struct") return;
  return {
    typeIdx,
    fieldIdx: definition.fields.length,
    types: mod.types.map((type) => (type === definition ? withCallAbsent(definition) : type)),
    initialize: [...init.slice(0, at), n(0), ...init.slice(at)],
  };
}

// A compact constructor can extend this exact private subtype after selection.
// Do not grow the bag for modules where no initialized constructor is emitted.
const markedBags = new WeakMap<
  NonNullable<NativeReceiverSlots["sourceCallProbe"]>,
  {
    typeIdx: number;
    definition: StructTypeDef;
  }
>();

export function installConstructorCell(
  slots: NativeReceiverSlots,
  types: TypeDef[],
  functions: PhysicalModuleStorage<NeutralInstr>["functions"],
) {
  const site = slots.sourceCallProbe;
  if (!site) return;
  const marked = markedBags.get(site);
  if (!marked) return;
  const { typeIdx, definition } = marked;
  const position = types.indexOf(definition);
  if (position < 0 || physicalTypeDefinition(types, typeIdx) !== definition) return;
  const init = functions[site.initFunction]!;
  const at = init.body.findIndex((op) => op.op === "record.new" && op.type === typeIdx);
  if (at < 0 || !publishesBag(init.body, at + 1)) return;
  const bag = init.body[at + 1];
  if (bag?.op !== "local.tee" || !slots.records) return;
  let changed = false;
  walkInstructionDag(init.body.slice(at + 2), (op) => {
    if ((op.op === "local.tee" || op.op === "local.set") && op.index === bag.index) changed = true;
  });
  if (changed) return;
  const field = definition.fields.length;
  const candidate = [...types];
  candidate[position] = {
    ...definition,
    fields: [...definition.fields, { name: "prototypeCell", type: nullableRef(slots.propEntry), mutable: true }],
  };
  const ids = canonicalTypes(candidate, new Map(), { id: 0 });
  if (ids.indexOf(ids[typeIdx]!) !== ids.lastIndexOf(ids[typeIdx]!)) return;
  types[position] = candidate[position]!;
  // MakeConstructor creates an own non-configurable data property. Keep
  // its cell in this bag, never the value or the closure. A missing cell
  // declines permanently. The verified table writers rehash live entries
  // by reference and tombstone before reuse. Linking new heritage replaces
  // the bag with a different subtype, which fails the read-side type test.
  functions[site.initFunction] = {
    ...init,
    body: [
      ...init.body.slice(0, at),
      objectNull(slots.propEntry),
      ...init.body.slice(at),
      get(bag.index),
      objectAs(typeIdx),
      get(bag.index),
      objectAs(typeIdx),
      globalGet(slots.records.prototypeKey),
      { op: "call", funcIdx: slots.findOwn },
      { op: "record.set", type: typeIdx, field },
    ],
  };
  return { typeIdx, field };
}

/** On every continuing path the key is the second operand. A built-in
 * takes the original path before any of the guarded helper calls. */
export function literalCallPrefix(head: readonly NeutralInstr[], keyLocal: number) {
  const prefix: NeutralInstr[] = [];
  let literalInKey = false;
  for (const [at, op] of head.entries()) {
    if (op.op === "local.tee" && op.index === keyLocal) {
      if (literalInKey || !isGet(head[at - 1], 1)) return;
      literalInKey = true;
    }
    if (op.op === "if" && op.blockType.kind === "empty" && !op.else?.length) prefix.push(miss);
    else if (
      op.op === "local.get" ||
      op.op === "global.get" ||
      op.op === "i32.const" ||
      op.op === "object.is" ||
      op.op === "object.as" ||
      op.op === "record.get" ||
      op.op === "i32.eqz" ||
      op.op === "i32.ne" ||
      isMiss(op) ||
      (op.op === "local.tee" && op.index >= 2)
    )
      prefix.push(op);
    else return;
  }
  return literalInKey ? prefix : undefined;
}

// A constant key can use the existing absence and parent witnesses without
// checking the literal again. Never reach the short probe via a value call.
// A miss resumes the full probe with both original operands. In particular
// the built-in checks, which may call helpers, must run only on that path.
function specializeCallLiteral(
  mod: PhysicalModuleStorage<NeutralInstr>,
  site: NonNullable<NativeReceiverSlots["sourceCallProbe"]>,
  head: NeutralInstr[],
  keyLocal: number,
  hit: NeutralInstr[],
) {
  const probe = mod.functions[site.probe]!;
  const signature = physicalTypeDefinition(mod.types, probe.typeIdx);
  if (mod.imports.length || signature?.kind !== "func" || signature.params.length !== 2) return;
  const prefix = literalCallPrefix(head, keyLocal);
  if (!prefix) return;
  const entry = mod.functions.length;
  const match = directCallMatcher(mod);
  const rewrite = projectionRewriter(seek([], mod, { calls: [site.probe] }), (ops, child) =>
    ops.map((op, i) =>
      op.op === "call" && match(op, site.probe) && adjacentLiteralKey(ops, i - 1)?.index === site.callKey
        ? { ...op, funcIdx: entry }
        : rewriteChildren(op, child),
    ),
  );
  let used = false;
  for (const [i, fn] of mod.functions.entries()) {
    if (i === site.probe) continue;
    const body = rewrite(fn.body);
    if (body === fn.body) continue;
    mod.functions[i] = { ...fn, body };
    used = true;
  }
  if (used)
    mod.functions.push({
      name: "__read_literal_function_call",
      typeIdx: probe.typeIdx,
      exported: false,
      locals: probe.locals,
      body: [
        { op: "block", blockType: { kind: "empty" }, body: [...prefix, ...hit] },
        get(0),
        get(1),
        { op: "call", funcIdx: site.probe },
      ],
    });
}

/** A scalar on the actual source bag remembers absence, never the closure or
 * prototype values. The initializer installs it only on new bags. */
export function installSourceClosureCallProof(
  mod: PhysicalModuleStorage<NeutralInstr>,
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
  const clear = ifEmpty([get(0), objectAs(typeIdx), n(0), { op: "record.set", type: typeIdx, field: fieldIdx }]);
  let writes = 0;
  let ownerChanged = false;
  walkInstructionDag(insert.body, (op) => {
    if (op.op === "sequence.set" && op.type === slots.propMap) writes++;
    if ((op.op === "local.tee" || op.op === "local.set") && op.index === 0) ownerChanged = true;
  });
  if (writes !== 1 || ownerChanged) return;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const retire = (ops: NeutralInstr[]): NeutralInstr[] => {
    const found = memo.get(ops);
    if (found) return found;
    const updated: NeutralInstr[] = [];
    memo.set(ops, updated);
    for (const op of ops) {
      // Only a new key can break an absence proof. Rehash and tombstones
      // retain or remove existing keys, and descriptor payload writes do not add one.
      if (op.op === "sequence.set" && op.type === slots.propMap) updated.push(get(0), objectIs(typeIdx), clear);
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
  const sourceFlags: NeutralInstr[] = [];
  let at = 3;
  while (at < bagChecks.length) {
    const [base, type, field, mask, masked, decline] = bagChecks.slice(at, at + 6);
    if (!isGet(base, bag)) break;
    if (type?.op === "object.is" && isMiss(field)) {
      sourceFlags.push(base, type, field!);
      at += 3;
    } else if (
      type?.op === "object.as" &&
      !type.nullable &&
      type.type === slots.object &&
      objectField(field, slots, OBJECT_FIELD.flags) &&
      mask?.op === "i32.const" &&
      masked?.op === "i32.and" &&
      isMiss(decline)
    ) {
      // Consecutive exclusions read the same flags word with no intervening
      // effect. Either branch rejects the hit, so test the union once.
      const prior = sourceFlags.at(-3);
      if (prior?.op === "i32.const") sourceFlags[sourceFlags.length - 3] = n(prior.value | mask.value);
      else sourceFlags.push(base, type, field!, mask, masked, decline!);
      at += 6;
    } else break;
  }
  const objectTest = bagChecks[0];
  const witnessed = [
    get(bag),
    objectIs(typeIdx),
    eqz,
    miss,
    get(bag),
    objectAs(typeIdx),
    recordGet(typeIdx, fieldIdx),
    eqz,
    miss,
  ];
  const warm: NeutralInstr[] =
    parent.warm &&
    objectTest?.op === "object.is" &&
    objectTest.type === slots.object &&
    bagChecks[1]?.op === "i32.eqz" &&
    isMiss(bagChecks[2]) &&
    at === bagChecks.length
      ? [
          {
            op: "block",
            blockType: { kind: "empty" },
            body: [
              ...witnessed,
              get(key),
              objectAs(COMPARABLE_OBJECT),
              globalGet(site.callKey),
              eq,
              eqz,
              miss,
              ...sourceFlags,
              ...parent.warm,
            ],
          },
        ]
      : [];
  const guarded: NeutralInstr[] = [
    get(bag),
    objectIs(typeIdx),
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [get(key), objectAs(COMPARABLE_OBJECT), { op: "global.get", index: site.callKey }, { op: "object.same" }],
      else: [n(0)],
    },
    { op: "local.tee", index: eligible },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [get(bag), objectAs(typeIdx), recordGet(typeIdx, fieldIdx)],
      else: [n(0)],
    },
    eqz,
    ifEmpty([
      ...oneBlockDeeper(slow),
      get(eligible),
      ifEmpty([get(bag), objectAs(typeIdx), n(1), { op: "record.set", type: typeIdx, field: fieldIdx }]),
    ]),
  ];
  const definition = physicalTypeDefinition(types, typeIdx);
  if (retireParent !== undefined && definition?.kind === "struct" && definition.superTypeIdx === slots.object)
    markedBags.set(site, { typeIdx, definition });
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
            { name: "callParentEntry", type: nullableRef(slots.propEntry) },
            { name: "callParentOwner", type: nullableRef(slots.object) },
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
  if (parent.warm && warm.length)
    specializeCallLiteral(mod, site, prefix.slice(0, bagRead + 2), key, [...witnessed, ...sourceFlags, ...parent.warm]);
}
