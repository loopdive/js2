// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  FRESH_RECORD_OPERANDS,
  FRESH_RECORD_VALUES,
  type FreshRecordInitializer,
  FRESH_RECORD_SLOT_BITS,
  NATIVE_OBJECT_INITIAL_CAPACITY,
} from "../../../shared/contracts/ordinary-record-layout.js";
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";
import { localGet as get, localSet as set, i32Const as num } from "./emit-idioms.js";

type Lookup = {
  readonly objectType: TypeHandle;
  readonly findOwn: FuncHandle;
  readonly stringWrapperType?: TypeHandle;
};
type Bindings = Lookup & {
  readonly mapType: TypeHandle;
  readonly entryType: TypeHandle;
};

const slots = FRESH_RECORD_OPERANDS + 1;
const [object, table, cursor, next, depth] = [slots + 1, slots + 2, slots + 3, slots + 4, slots + 5];
const empty = { kind: "empty" } as const;
const failIf: NeutralInstr = { op: "if", blockType: empty, then: [num(0), { op: "return" }] };
const field = (d: Pick<Lookup, "objectType">, receiver: number, fieldIdx: number): NeutralInstr[] => [
  get(receiver),
  { op: "record.get", type: d.objectType, field: fieldIdx },
];

/** Run `fail` unless the object in the local `receiver` is a plain one: the realm fills its own objects on demand. */
export function guardOrdinaryObject(
  d: Pick<Lookup, "objectType" | "stringWrapperType">,
  receiver: number,
  fail: NeutralInstr = failIf,
): NeutralInstr[] {
  return [
    ...(d.stringWrapperType === undefined
      ? []
      : [get(receiver), { op: "object.is", type: d.stringWrapperType } as const, fail]),
    ...field(d, receiver, OBJECT_FIELD.flags),
    num(~flags.nullPrototype),
    { op: "i32.and" },
    fail,
  ];
}

/** Every prototype must explicitly hold none of the keys. A partial/exotic walk declines before changing the receiver. */
export function guardRecordPrototypes(
  d: Lookup,
  keys: readonly number[],
  locals: { object: number; cursor: number; next: number; depth: number },
  probe?: { map: number; checkAt: (index: number, fullLookup: NeutralInstr[]) => NeutralInstr[] },
): NeutralInstr[] {
  const { object, cursor, next, depth } = locals;
  const checkKey = (key: number, index: number): NeutralInstr[] => {
    const fullLookup: NeutralInstr[] = [
      get(cursor),
      { op: "object.non_null" },
      get(key),
      { op: "call", funcIdx: d.findOwn },
      { op: "object.is_null" },
      { op: "i32.eqz" },
      failIf,
    ];
    return probe ? probe.checkAt(index, fullLookup) : fullLookup;
  };
  return [
    get(object),
    set(cursor),
    {
      op: "block",
      blockType: empty,
      body: [
        {
          op: "loop",
          blockType: empty,
          body: [
            ...field(d, cursor, OBJECT_FIELD.proto),
            { op: "local.tee", index: next },
            { op: "object.is_null" },
            {
              op: "if",
              blockType: empty,
              then: [
                ...field(d, cursor, OBJECT_FIELD.flags),
                num(flags.nullPrototype),
                { op: "i32.and" },
                { op: "i32.eqz" },
                failIf,
                { op: "br", depth: 2 },
              ],
            },
            get(next),
            set(cursor),
            ...guardOrdinaryObject(d, cursor),
            get(depth),
            num(4),
            { op: "i32.ge_u" },
            failIf,
            get(depth),
            num(1),
            { op: "i32.add" },
            set(depth),
            ...field(d, cursor, OBJECT_FIELD.count),
            {
              op: "if",
              blockType: empty,
              then: [
                ...field(d, cursor, OBJECT_FIELD.props),
                ...(probe ? [{ op: "local.tee" as const, index: probe.map }] : []),
                { op: "object.is_null" },
                failIf,
                ...keys.flatMap(checkKey),
              ],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/** The first insertion stores the canonical key and a data value, with no accessor halves. */
export function freshOrdinaryDataEntry(
  typeIdx: TypeHandle,
  key: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
  attributes: number,
  sequence: number | NeutralInstr,
): NeutralInstr[] {
  return [
    ...key,
    ...value,
    num(attributes),
    typeof sequence === "number" ? num(sequence) : sequence,
    { op: "object.null", type: flags.noneHeap },
    { op: "object.null", type: flags.noneHeap },
    { op: "record.new", type: typeIdx },
  ];
}

/** {@link freshOrdinaryDataEntry} of a key and a value that push externrefs. */
export const knownDataEntry = (
  typeIdx: TypeHandle,
  key: readonly NeutralInstr[],
  value: readonly NeutralInstr[],
  attributes: number,
  sequence: number,
): NeutralInstr[] =>
  freshOrdinaryDataEntry(
    typeIdx,
    [...key, { op: "value.to_object" }, { op: "object.as", type: COMPARABLE_OBJECT }],
    [...value, { op: "value.to_object" }],
    attributes,
    sequence,
  );

export function publishFreshTableCount(typeIdx: TypeHandle, receiver: number, count: number): NeutralInstr[] {
  return [OBJECT_FIELD.count, OBJECT_FIELD.nextSeq].flatMap((fieldIdx): NeutralInstr[] => [
    get(receiver),
    num(count),
    { op: "record.set", type: typeIdx, field: fieldIdx },
  ]);
}

function initializeTable(d: Bindings, keys: readonly number[], values: readonly number[]): NeutralInstr[] {
  const mask = NATIVE_OBJECT_INITIAL_CAPACITY - 1;
  return [
    ...keys.flatMap((key, sequence): NeutralInstr[] => [
      get(table),
      get(slots),
      ...(sequence === 0 ? [] : [num(sequence * FRESH_RECORD_SLOT_BITS), { op: "i32.shr_u" } as const]),
      num(mask),
      { op: "i32.and" },
      ...knownDataEntry(
        d.entryType,
        [get(key)],
        [get(values[sequence]!)],
        flags.writable | flags.enumerable | flags.configurable,
        sequence,
      ),
      { op: "sequence.set", type: d.mapType },
    ]),
    ...publishFreshTableCount(d.objectType, object, keys.length),
  ];
}

/** The Prepared selection has authenticated the distinct literal keys and the packed collision-resolving slots. */
export function buildFreshOrdinaryRecordDefinition(
  d: Bindings,
  initializer: FreshRecordInitializer,
): SourceObjectDefinition {
  const values = FRESH_RECORD_VALUES[initializer];
  const keys = values.map((_, index) => index + 1);
  const objectRef = { kind: "ref_null", typeIdx: d.objectType } as const;
  return {
    locals: [
      { name: "object", type: objectRef },
      { name: "table", type: { kind: "ref_null", typeIdx: d.mapType } },
      { name: "cursor", type: objectRef },
      { name: "next", type: objectRef },
      { name: "depth", type: { kind: "i32" } },
    ],
    body: [
      get(0),
      { op: "value.to_object" },
      { op: "object.is", type: d.objectType },
      { op: "i32.eqz" },
      failIf,
      get(0),
      { op: "value.to_object" },
      { op: "object.as", type: d.objectType },
      set(object),
      ...guardOrdinaryObject(d, object),
      ...field(d, object, OBJECT_FIELD.count),
      ...field(d, object, OBJECT_FIELD.tombstones),
      { op: "i32.or" },
      ...field(d, object, OBJECT_FIELD.nextSeq),
      { op: "i32.or" },
      failIf,
      ...field(d, object, OBJECT_FIELD.props),
      { op: "local.tee", index: table },
      { op: "object.is_null" },
      failIf,
      get(table),
      { op: "sequence.length" },
      num(NATIVE_OBJECT_INITIAL_CAPACITY),
      { op: "i32.ne" },
      failIf,
      ...guardRecordPrototypes(d, keys, { object, cursor, next, depth }),
      ...initializeTable(d, keys, values),
      num(1),
    ],
  };
}
