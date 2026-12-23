// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { EQ_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import {
  FRESH_RECORD_OPERANDS,
  FRESH_RECORD_VALUES,
  type FreshRecordInitializer,
  FRESH_RECORD_SLOT_BITS,
  NATIVE_OBJECT_INITIAL_CAPACITY,
} from "../../../shared/contracts/ordinary-record-layout.js";
import type { FuncHandle, Instr, TypeHandle } from "../../../wasm/model/instructions.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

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
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const num = (value: number): Instr => ({ op: "i32.const", value });
const failIf: Instr = { op: "if", blockType: empty, then: [num(0), { op: "return" }] };
const field = (d: Lookup, receiver: number, fieldIdx: number): Instr[] => [
  get(receiver),
  { op: "struct.get", typeIdx: d.objectType, fieldIdx },
];

function guardOrdinaryObject(d: Lookup, receiver: number): Instr[] {
  return [
    ...(d.stringWrapperType === undefined
      ? []
      : [get(receiver), { op: "ref.test", typeIdx: d.stringWrapperType } as const, failIf]),
    ...field(d, receiver, OBJECT_FIELD.flags),
    num(~flags.nullPrototype),
    { op: "i32.and" },
    failIf,
  ];
}

/** Every prototype must explicitly hold none of the keys. A partial/exotic walk declines before changing the receiver. */
export function guardRecordPrototypes(
  d: Lookup,
  keys: readonly number[],
  locals: { object: number; cursor: number; next: number; depth: number },
  probe?: { map: number; checkAt: (index: number, fullLookup: Instr[]) => Instr[] },
): Instr[] {
  const { object, cursor, next, depth } = locals;
  const checkKey = (key: number, index: number): Instr[] => {
    const fullLookup: Instr[] = [
      get(cursor),
      { op: "ref.as_non_null" },
      get(key),
      { op: "call", funcIdx: d.findOwn },
      { op: "ref.is_null" },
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
            { op: "ref.is_null" },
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
                { op: "ref.is_null" },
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
  key: readonly Instr[],
  value: readonly Instr[],
  attributes: number,
  sequence: number | Instr,
): Instr[] {
  return [
    ...key,
    ...value,
    num(attributes),
    typeof sequence === "number" ? num(sequence) : sequence,
    { op: "ref.null", typeIdx: flags.noneHeap },
    { op: "ref.null", typeIdx: flags.noneHeap },
    { op: "struct.new", typeIdx },
  ];
}

export function publishFreshTableCount(typeIdx: TypeHandle, receiver: number, count: number): Instr[] {
  return [OBJECT_FIELD.count, OBJECT_FIELD.nextSeq].flatMap((fieldIdx): Instr[] => [
    get(receiver),
    num(count),
    { op: "struct.set", typeIdx, fieldIdx },
  ]);
}

function initializeTable(d: Bindings, keys: readonly number[], values: readonly number[]): Instr[] {
  const mask = NATIVE_OBJECT_INITIAL_CAPACITY - 1;
  return [
    ...keys.flatMap((key, sequence): Instr[] => [
      get(table),
      get(slots),
      ...(sequence === 0 ? [] : [num(sequence * FRESH_RECORD_SLOT_BITS), { op: "i32.shr_u" } as const]),
      num(mask),
      { op: "i32.and" },
      ...freshOrdinaryDataEntry(
        d.entryType,
        [get(key), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: EQ_HEAP_TYPE }],
        [get(values[sequence]!), { op: "any.convert_extern" }],
        flags.writable | flags.enumerable | flags.configurable,
        sequence,
      ),
      { op: "array.set", typeIdx: d.mapType },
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
      { op: "any.convert_extern" },
      { op: "ref.test", typeIdx: d.objectType },
      { op: "i32.eqz" },
      failIf,
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: d.objectType },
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
      { op: "ref.is_null" },
      failIf,
      get(table),
      { op: "array.len" },
      num(NATIVE_OBJECT_INITIAL_CAPACITY),
      { op: "i32.ne" },
      failIf,
      ...guardRecordPrototypes(d, keys, { object, cursor, next, depth }),
      ...initializeTable(d, keys, values),
      num(1),
    ],
  };
}
