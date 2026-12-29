// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9332) The keys a for-in visits where the walked object is an ordinary one and no object on its chain has an
 * enumerable property: its own enumerable names in creation order. Nothing inherited can be listed then, and nothing
 * can be hidden, so no list of seen keys is needed. Every other receiver takes the general walk behind this.
 */
import { NATIVE_STRING_MAX_LENGTH } from "../../../shared/contracts/longest-string.js";
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  block,
  objectAs,
  objectIs,
  recordGet,
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { eachOrdinaryParent } from "./fresh-ordinary-record-body.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import {
  admitPlainObject,
  eachEntry,
  entryField,
  entryFlag,
  entryValue,
  isObject,
  objectField,
  type PlainObjectOperands,
  refuseGlobalObject,
  refuseSymbol,
  refuseUnlessName,
  refuseUnlessData,
  SCAN_DEPTH,
  scanSlots,
} from "./plain-own-entries.js";

/** Names come from an array over all numbers the object gave to keys: as many as this per key, beside its table's length. */
const NUMBERS_PER_KEY = 4;

const receiverSlots = (d: PlainObjectOperands) => ({
  ...scanSlots(d),
  parent: { name: "plainParent", type: nullableRef(d.objectTypeIdx) },
  link: { name: "plainLink", type: nullableRef(d.objectTypeIdx) },
});
const slotTable = (d: PlainObjectOperands, first: number) =>
  localSlotTable(first, {
    ...receiverSlots(d),
    names: { name: "plainNames", type: nullableRef(d.vectorArrayTypeIdx) },
    span: i32Local("plainSpan"),
    count: i32Local("plainCount"),
  });
type Slots = ReturnType<typeof slotTable>["at"];

/** Leaves the block around it where the receiver or an object on its chain is not a plain one or would add a key. */
function admitReceiver(d: PlainObjectOperands, at: Omit<Slots, "names" | "span" | "count">): NeutralInstr[] {
  const { owner, parent, link } = at;
  const plain = { objectType: d.objectTypeIdx, stringWrapperType: d.stringWrapperType };
  const fail = (depth: number): NeutralInstr => ({ op: "br_if", depth });
  return [
    ...admitPlainObject(d, owner),
    get(owner),
    set(parent),
    eachOrdinaryParent(
      plain,
      { cursor: parent, next: link },
      {
        fail,
        endsAt: isObject(d, parent, d.objectPrototype),
        body: [
          ...refuseGlobalObject(d, parent, 2),
          ...objectField(d, parent, OBJECT_FIELD.count),
          ifEmpty<NeutralInstr>(
            eachEntry(d, at, parent, [...entryFlag(d, at, flags.enumerable), fail(SCAN_DEPTH + 3)]),
          ),
        ],
      },
    ),
  ];
}

/** A literal name proves a string key without an array index for the lifetime of the entry. */
function unlessLiteral(d: PlainObjectOperands, at: Pick<Slots, "entry">, checks: NeutralInstr[]): NeutralInstr[] {
  return [...entryFlag(d, at, flags.literalName), { op: "i32.eqz" }, ifEmpty<NeutralInstr>(checks)];
}

/**
 * Puts each enumerable name at the number it was created by. Leaves the block around it for a key with an order of its
 * own, for a module's binding, whose read may throw, and for few keys among many numbers.
 */
function collectNames(d: PlainObjectOperands, at: Slots): NeutralInstr[] {
  const { owner, names, span, count } = at;
  return [
    ...objectField(d, owner, OBJECT_FIELD.nextSeq),
    tee(span),
    ...objectField(d, owner, OBJECT_FIELD.count),
    n(NUMBERS_PER_KEY),
    { op: "i32.mul" },
    ...objectField(d, owner, OBJECT_FIELD.props),
    { op: "sequence.length" },
    { op: "i32.add" },
    { op: "i32.gt_u" },
    { op: "br_if", depth: 0 },
    get(span),
    { op: "sequence.new_default", type: d.vectorArrayTypeIdx },
    set(names),
    ...eachEntry(d, at, owner, [
      ...entryFlag(d, at, flags.moduleBinding),
      { op: "br_if", depth: SCAN_DEPTH },
      ...entryFlag(d, at, flags.enumerable),
      ifEmpty<NeutralInstr>([
        ...unlessLiteral(d, at, refuseUnlessName(d, at, SCAN_DEPTH + 2, 1)),
        get(names),
        ...entryField(d, at, PROP_ENTRY_FIELD.seq),
        ...entryValue(d, at, PROP_ENTRY_FIELD.key),
        { op: "sequence.set", type: d.vectorArrayTypeIdx },
        ...increment(count),
      ]),
    ]),
  ];
}

/** Each live entry has a distinct creation number below span. A full snapshot has no gaps to close. */
function returnNames(d: PlainObjectOperands, { names, cursor, span, count }: Slots): NeutralInstr[] {
  const name: NeutralInstr[] = [get(names), get(cursor), { op: "sequence.get", type: d.vectorArrayTypeIdx }];
  const compact: NeutralInstr[] = [
    n(0),
    set(count),
    n(0),
    set(cursor),
    ...whileLoopInstrs<NeutralInstr>([
      get(cursor),
      get(span),
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      ...name,
      { op: "object.is_null" },
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([
        get(names),
        get(count),
        ...name,
        { op: "sequence.set", type: d.vectorArrayTypeIdx },
        ...increment(count),
      ]),
      ...increment(cursor),
    ]),
  ];
  return [
    get(count),
    get(span),
    { op: "i32.ne" },
    ifEmpty<NeutralInstr>(compact),
    get(count),
    get(names),
    { op: "object.non_null" },
    { op: "record.new", type: d.vectorTypeIdx },
    { op: "value.from_object" },
    { op: "return" },
  ];
}

/** Returns the list, or falls through where the general walk has to answer. */
export function plainForInKeys(d: PlainObjectOperands, first: number): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { locals, at } = slotTable(d, first);
  return {
    locals,
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [...admitReceiver(d, at), ...collectNames(d, at), ...returnNames(d, at)],
      },
    ],
  };
}

/** Literal tables add their answers at the end of this block. Only the original
 * empty prefix is covered. No installed answer means a miss for every input. */
export function joinedKeyGuard(d: PlainObjectOperands, string: number) {
  const { locals, at } = localSlotTable(3, receiverSlots(d));
  const body: NeutralInstr[] = [
    block([
      get(1),
      { op: "value.to_object" },
      objectIs(string),
      { op: "i32.eqz" },
      { op: "br_if", depth: 0 },
      get(1),
      { op: "value.to_object" },
      objectAs(string),
      recordGet(string, 0),
      { op: "br_if", depth: 0 },
      ...admitReceiver(d, at),
      ...objectField(d, at.owner, OBJECT_FIELD.count),
      n(2),
      { op: "i32.lt_u" },
      { op: "br_if", depth: 0 },
    ]),
    { op: "value.null" },
  ];
  return { locals, body };
}

/** With nonempty names every selected entry after the first costs one
 * separator, independent of order. An empty name or overflow needs the
 * original order and its original exception site. Both addends are at
 * most the string limit, so the sum fits in a signed word. */
function addName(d: PlainObjectOperands, at: Omit<Slots, "names" | "span">, string: number): NeutralInstr[] {
  return [
    // Only selected names contribute. The descriptor check still precedes the truth test.
    ...unlessLiteral(d, at, refuseSymbol(d, at, SCAN_DEPTH + 2)),
    ...entryField(d, at, PROP_ENTRY_FIELD.key),
    objectAs(string),
    recordGet(string, 0),
    // The incoming length is already in count, so its parameter can hold the current key length.
    tee(1),
    { op: "i32.eqz" },
    { op: "br_if", depth: SCAN_DEPTH + 1 },
    get(at.count),
    get(at.count),
    { op: "i32.eqz" },
    { op: "i32.eqz" },
    { op: "i32.add" },
    get(1),
    { op: "i32.add" },
    tee(at.count),
    n(NATIVE_STRING_MAX_LENGTH),
    { op: "i32.gt_u" },
    { op: "br_if", depth: SCAN_DEPTH + 1 },
  ];
}

/** Order is immaterial when the only action is to count truthy data. On a
 * miss no accessor or conversion with user effects has run. */
export function countTruthyEntries(
  d: PlainObjectOperands,
  truth: FuncHandle | undefined,
  string?: number,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  if (truth === undefined) return { locals: [], body: [n(-1)] };
  const { locals, at } = localSlotTable(string === undefined ? 1 : 2, {
    ...receiverSlots(d),
    count: i32Local("plainCount"),
  });
  const { owner, count } = at;
  const test: NeutralInstr[] = [...entryValue(d, at, PROP_ENTRY_FIELD.value), { op: "call", funcIdx: truth }];
  const step: NeutralInstr[] =
    string === undefined
      ? [
          ...refuseSymbol(d, at, SCAN_DEPTH),
          get(count),
          ...test,
          { op: "i32.eqz" },
          { op: "i32.eqz" },
          { op: "i32.add" },
          set(count),
        ]
      : [...test, ifEmpty<NeutralInstr>(addName(d, at, string))];
  return {
    locals,
    body: [
      block([
        ...admitReceiver(d, at),
        ...objectField(d, owner, OBJECT_FIELD.props),
        { op: "object.is_null" },
        { op: "br_if", depth: 0 },
        ...(string === undefined ? [] : [get(1), set(count)]),
        ...eachEntry(d, at, owner, [...refuseUnlessData(d, at, SCAN_DEPTH), ...step]),
        get(count),
        { op: "return" },
      ]),
      n(-1),
    ],
  };
}
