// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { counterLoopInstrs } from "./emit-idioms.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { exactUnsignedIndex } from "./emit-idioms.js";
import { BUILTIN_FIXED_FLAG, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";
import { tombstoneOwnEntry } from "./builtin-function-property-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { buildOrdinaryObjectNewDataEntry } from "./ordinary-object-descriptor-data.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  testBrand,
} from "./ordinary-object-descriptor-common.js";

const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const n = (value: number): PlainInstr => ({ op: "i32.const", value });
const miss: NeutralInstr = { op: "br_if", depth: 0 };

type Operands = Pick<
  BuiltinFunctionPrototypeOperands,
  "state" | "objectTypeIdx" | "entryTypeIdx" | "mapTypeIdx" | "findOrdinary" | "lengthKey"
>;

type Push = {
  kind: "push";
  arrayPrototype: number;
  objectPrototype: number;
  objGrowIdx: FuncHandle;
  objInsertIdx: FuncHandle;
};
type TailMode =
  | { kind: "read" | "pop" | "shift" | "index" | "field" }
  | { kind: "scan"; indexRead: FuncHandle; fieldRead: FuncHandle }
  | Push;

/** Push and shift use the same local slots after lengthEntry, with different types. */
function mutationLocals(kind: TailMode["kind"], d: Operands): LocalDef[] {
  if (kind === "shift")
    return [
      { name: "elements", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
      { name: "at", type: { kind: "i32" } },
    ];
  if (kind !== "push") return [];
  return [
    { name: "prototype", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
    { name: "capacity", type: { kind: "i32" } },
    { name: "indexKey", type: { kind: "externref" } },
    { name: "load", type: { kind: "i32" } },
    { name: "sequence", type: { kind: "i32" } },
  ];
}

/** Read or mutate the tail, or (#8512) take the first element, after proving the live Array descriptors. */
export function buildArrayTail(
  d: Operands,
  indexKey: FuncHandle,
  mode: TailMode,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const popping = mode.kind === "pop";
  const shifting = mode.kind === "shift";
  const pushing = mode.kind === "push";
  const reading = mode.kind === "read";
  const first = mode.kind === "scan" ? 5 : popping || shifting ? 1 : 2;
  const [value, object, entry, length, lengthEntry, prototype, capacity, key, load, sequence] = [
    first,
    first + 1,
    first + 2,
    first + 3,
    first + 4,
    first + 5,
    first + 6,
    first + 7,
    first + 8,
    first + 9,
  ];
  const [elements, at] = [prototype, capacity];
  const index = [get(length), n(1), { op: "i32.sub" }] satisfies NeutralInstr[];
  const objectField = (fieldIdx: number): NeutralInstr => ({
    op: "record.get",
    type: d.objectTypeIdx,
    field: fieldIdx,
  });
  const entryField = (fieldIdx: number): NeutralInstr => ({ op: "record.get", type: d.entryTypeIdx, field: fieldIdx });
  const atDepth = (depth: number): NeutralInstr => (depth === 0 ? miss : { op: "br_if", depth });
  const objectGuard = (depth = 0, owner = object): NeutralInstr[] => [
    tee(value),
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    atDepth(depth),
    get(value),
    { op: "object.as", type: d.objectTypeIdx },
    tee(owner),
    objectField(OBJECT_FIELD.flags),
  ];
  const find = (owner: number, property: readonly NeutralInstr[]): NeutralInstr[] => [
    get(owner),
    { op: "object.non_null" },
    ...property,
    { op: "call", funcIdx: d.findOrdinary },
  ];
  const ownEntry = (
    property: readonly NeutralInstr[],
    writable: boolean,
    owner: number,
    depth: number,
  ): NeutralInstr[] => [
    ...find(owner, property),
    tee(entry),
    { op: "object.is_null" },
    atDepth(depth),
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, writable),
    ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
    atDepth(depth),
  ];
  const ownData = (property: readonly NeutralInstr[], writable = false, owner = object, depth = 0): NeutralInstr[] => [
    ...ownEntry(property, writable, owner, depth),
    get(entry),
    entryField(PROP_ENTRY_FIELD.value),
  ];
  const guardedReceiver: NeutralInstr[] = [
    { op: "global.get", index: d.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(0),
    { op: "value.to_object" },
    ...objectGuard(),
  ];
  const readLocals: LocalDef[] = [
    { name: "value", type: { kind: "anyref" } },
    { name: "object", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
    { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
  ];
  if (mode.kind === "scan") {
    const array = lengthEntry,
      mask = prototype;
    const i31 = (local: number): NeutralInstr[] => [
      get(local),
      { op: "object.as", type: SMALL_INTEGER },
      { op: "integer.unbox" },
    ];
    const validI31 = (depth: number): NeutralInstr[] => [
      tee(value),
      { op: "object.is", type: SMALL_INTEGER },
      { op: "i32.eqz" },
      atDepth(depth),
    ];
    const element = capacity;
    return {
      locals: [
        ...readLocals,
        { name: "remaining", type: { kind: "i32" } },
        { name: "array", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
        { name: "mask", type: { kind: "i32" } },
        { name: "element", type: { kind: "externref" } },
      ],
      body: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            ...guardedReceiver,
            miss,
            ...ownData([get(1)]),
            ...objectGuard(0, array),
            n(flags.arrayExotic),
            { op: "i32.ne" },
            miss,
            ...ownData(d.lengthKey, false, array),
            ...validI31(0),
            ...i31(value),
            set(length),
            get(3),
            set(mask),
            get(4),
            { op: "value.to_object" },
            tee(value),
            { op: "object.is_null" },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [get(value), ...validI31(1), get(mask), ...i31(value), { op: "i32.or" }, set(mask)],
            },
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                get(length),
                n(0),
                { op: "i32.le_s" },
                atDepth(1),
                get(array),
                { op: "value.from_object" },
                get(length),
                n(1),
                { op: "i32.sub" },
                tee(length),
                { op: "f64.convert_i32_s" },
                { op: "call", funcIdx: mode.indexRead },
                tee(element),
                { op: "object.is_null" },
                atDepth(1),
                get(element),
                get(2),
                { op: "call", funcIdx: mode.fieldRead },
                { op: "value.to_object" },
                ...validI31(1),
                get(mask),
                ...i31(value),
                { op: "i32.and" },
                { op: "i32.eqz" },
                miss,
                get(element),
                { op: "return" },
              ],
            },
          ],
        },
        { op: "value.null" },
      ],
    };
  }
  if (mode.kind === "index" || mode.kind === "field") {
    // Look up only the current own descriptor. A hole, accessor, JS null or
    // other failed proof leaves this single Get to the ordinary path.
    const indexed = mode.kind === "index";
    const checkedKey: NeutralInstr[] = indexed
      ? [
          ...exactUnsignedIndex(1, length, miss),
          get(length),
          n(-1),
          { op: "i32.eq" },
          miss,
          get(length),
          { op: "call", funcIdx: indexKey },
        ]
      : [get(1)];
    return {
      locals: indexed ? [...readLocals, { name: "index", type: { kind: "i32" } }] : readLocals,
      body: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            ...guardedReceiver,
            // No flag at all but an array's brand.
            n(indexed ? flags.arrayExotic : 0),
            { op: "i32.ne" },
            miss,
            ...ownData(checkedKey),
            { op: "value.from_object" },
            { op: "return" },
          ],
        },
        { op: "value.null" },
      ],
    };
  }
  /** After `answer` leaves the result and the last element's entry in `entry`: `move`, then drop that element. */
  const dropLast = (answer: readonly NeutralInstr[], move: readonly NeutralInstr[]): NeutralInstr[] => [
    ...answer,
    tee(value),
    { op: "object.is_null" },
    miss,
    get(entry),
    entryField(PROP_ENTRY_FIELD.flags),
    n(flags.configurable),
    { op: "i32.and" },
    { op: "i32.eqz" },
    miss,
    ...move,
    // The old length already bounds every live index. Deleting its last entry
    // leaves no other index that shrinking by one has to visit.
    ...tombstoneOwnEntry(d, object, entry),
    get(lengthEntry),
    ...index,
    { op: "integer.box" },
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    get(value),
  ];
  const removed = (): NeutralInstr[] => {
    if (!shifting) return dropLast(ownData([...index, { op: "call", funcIdx: indexKey }]), []);
    const ownElement = [...ownEntry([get(at), { op: "call", funcIdx: indexKey }], true, object, 2), get(entry)];
    const { first, move } = shiftElements(d, { object, length, elements, at }, ownElement);
    return dropLast(first, move);
  };
  return {
    locals: [
      ...readLocals,
      { name: "length", type: { kind: "i32" } },
      ...(!reading ? [{ name: "lengthEntry", type: { kind: "ref_null" as const, typeIdx: d.entryTypeIdx } }] : []),
      ...mutationLocals(mode.kind, d),
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...guardedReceiver,
          ...(reading
            ? [miss, ...ownData([get(1)]), ...objectGuard()]
            : [
                n(flags.sealed | BUILTIN_FIXED_FLAG | BUILTIN_IDENTITY_ONLY_FLAG | (pushing ? flags.nonExtensible : 0)),
                { op: "i32.and" } as const,
                miss,
                get(object),
                objectField(OBJECT_FIELD.flags),
              ]),
          ...testBrand([], flags.arrayExotic),
          { op: "i32.eqz" },
          miss,
          ...ownData(d.lengthKey, !reading),
          ...(!reading ? [get(entry), set(lengthEntry)] : []),
          tee(value),
          { op: "object.is", type: SMALL_INTEGER },
          { op: "i32.eqz" },
          miss,
          get(value),
          { op: "object.as", type: SMALL_INTEGER },
          { op: "integer.unbox" },
          tee(length),
          n(pushing ? 0x3fffffff : 0),
          { op: pushing ? "i32.ge_u" : "i32.le_s" },
          miss,
          ...(pushing
            ? buildPushTail(
                d,
                mode,
                indexKey,
                { value, object, length, lengthEntry, prototype, capacity, key, load, sequence },
                objectField,
                find,
              )
            : reading
              ? ownData([...index, { op: "call", funcIdx: indexKey }])
              : removed()),
          // A null value signals a miss; the pop arm checks it before mutating.
          { op: "value.from_object" },
          { op: "return" },
        ],
      },
      { op: "value.null" },
    ],
  };
}

/**
 * (#8512) The elements of an array for a shift. `first` collects every index's entry, by `ownElement` of the index in
 * `at` (which misses for a hole, an accessor or a read-only element), and answers the first value; `move` then hands
 * each value to the entry before, with no second lookup. No step can run JS, so nothing changes before the last proof.
 */
function shiftElements(
  d: Operands,
  { object, length, elements, at }: { object: number; length: number; elements: number; at: number },
  ownElement: NeutralInstr[],
): { first: NeutralInstr[]; move: NeutralInstr[] } {
  const element = (offset: number): NeutralInstr[] => [
    get(elements),
    get(at),
    ...(offset ? [n(offset), { op: "i32.sub" } as const] : []),
    { op: "sequence.get", type: d.mapTypeIdx },
  ];
  const value = { type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value };
  return {
    first: [
      // `length` is a property as well: a table with no more entries than elements has a hole, however long it is.
      get(object),
      { op: "record.get", type: d.objectTypeIdx, field: OBJECT_FIELD.count },
      get(length),
      { op: "i32.le_s" },
      miss,
      get(length),
      { op: "sequence.new_default", type: d.mapTypeIdx },
      set(elements),
      n(0),
      set(at),
      ...counterLoopInstrs<NeutralInstr>({
        i: at,
        bound: [get(length)],
        body: [get(elements), get(at), ...ownElement, { op: "sequence.set", type: d.mapTypeIdx }],
      }),
      n(0),
      set(at),
      ...element(0),
      { op: "record.get", ...value },
    ],
    move: [
      n(1),
      set(at),
      ...counterLoopInstrs<NeutralInstr>({
        i: at,
        bound: [get(length)],
        body: [...element(1), ...element(0), { op: "record.get", ...value }, { op: "record.set", ...value }],
      }),
    ],
  };
}

function buildPushTail(
  d: Operands,
  mode: Push,
  indexKey: FuncHandle,
  {
    value,
    object,
    length,
    lengthEntry,
    prototype,
    capacity,
    key,
    load,
    sequence,
  }: {
    value: number;
    object: number;
    length: number;
    lengthEntry: number;
    prototype: number;
    capacity: number;
    key: number;
    load: number;
    sequence: number;
  },
  objectField: (field: number) => NeutralInstr,
  find: (owner: number, property: readonly NeutralInstr[]) => NeutralInstr[],
): NeutralInstr[] {
  const verifyParent = (child: number, prototypeGlobal: number): NeutralInstr[] => [
    get(child),
    objectField(OBJECT_FIELD.proto),
    { op: "global.get", index: prototypeGlobal },
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    tee(prototype),
    { op: "object.same" },
    { op: "i32.eqz" },
    miss,
    ...find(prototype, [get(key)]),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
  ];
  return [
    get(length),
    { op: "call", funcIdx: indexKey },
    set(key),
    ...verifyParent(object, mode.arrayPrototype),
    ...verifyParent(prototype, mode.objectPrototype),
    get(prototype),
    objectField(OBJECT_FIELD.proto),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    miss,
    // Existing Array indices are strictly below its length. Both inherited
    // probes passed and the receiver is extensible. Neither grow nor native
    // insertion runs JS, so no additional preflight or setter call is needed.
    ...buildOrdinaryObjectNewDataEntry(
      { objectTypeIdx: d.objectTypeIdx, objGrowIdx: mode.objGrowIdx, objInsertIdx: mode.objInsertIdx },
      { object, capacity, load, sequence },
      {
        key: [get(key)],
        value: [get(1), { op: "value.to_object" }],
        attributes: [n(flags.writable | flags.enumerable | flags.configurable)],
        // Rehashing may replace property cells. Refresh the live length before writing it.
        onGrow: [...find(object, d.lengthKey), set(lengthEntry)],
      },
    ),
    get(lengthEntry),
    get(length),
    n(1),
    { op: "i32.add" },
    { op: "integer.box" },
    tee(value),
    { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
    get(value),
  ];
}
