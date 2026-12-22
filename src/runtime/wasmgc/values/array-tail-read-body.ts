// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import { type NeutralInstr, type PlainInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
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
  | { kind: "read" | "pop" | "index" | "field" }
  | { kind: "scan"; indexRead: FuncHandle; fieldRead: FuncHandle }
  | Push;

/** Read or mutate the tail after proving the live Array descriptors. */
export function buildArrayTail(
  d: Operands,
  indexKey: FuncHandle,
  mode: TailMode,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const popping = mode.kind === "pop";
  const pushing = mode.kind === "push";
  const reading = mode.kind === "read";
  const first = mode.kind === "scan" ? 5 : popping ? 1 : 2;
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
  const ownData = (property: readonly NeutralInstr[], writable = false, owner = object, depth = 0): NeutralInstr[] => [
    ...find(owner, property),
    tee(entry),
    { op: "object.is_null" },
    atDepth(depth),
    ...maskOwnDataEntryFlags(d.entryTypeIdx, entry, writable),
    ...(writable ? [n(flags.writable), { op: "i32.ne" } as const] : []),
    atDepth(depth),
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
  const finishPop: NeutralInstr[] = popping
    ? [
        tee(value),
        { op: "object.is_null" },
        miss,
        get(entry),
        entryField(PROP_ENTRY_FIELD.flags),
        n(flags.configurable),
        { op: "i32.and" },
        { op: "i32.eqz" },
        miss,
        // The old length already bounds every live index. Deleting its last entry
        // leaves no other index that shrinking by one has to visit.
        ...tombstoneOwnEntry(d, object, entry),
        get(lengthEntry),
        ...index,
        { op: "integer.box" },
        { op: "record.set", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.value },
        get(value),
      ]
    : [];
  return {
    locals: [
      ...readLocals,
      { name: "length", type: { kind: "i32" } },
      ...(!reading ? [{ name: "lengthEntry", type: { kind: "ref_null" as const, typeIdx: d.entryTypeIdx } }] : []),
      ...(pushing
        ? [
            { name: "prototype", type: { kind: "ref_null" as const, typeIdx: d.objectTypeIdx } },
            { name: "capacity", type: { kind: "i32" as const } },
            { name: "indexKey", type: { kind: "externref" as const } },
            { name: "load", type: { kind: "i32" as const } },
            { name: "sequence", type: { kind: "i32" as const } },
          ]
        : []),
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
          n(flags.arrayExotic),
          { op: "i32.and" },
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
            : [...ownData([...index, { op: "call", funcIdx: indexKey }]), ...finishPop]),
          // A null value signals a miss; the pop arm checks it before mutating.
          { op: "value.from_object" },
          { op: "return" },
        ],
      },
      { op: "value.null" },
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
