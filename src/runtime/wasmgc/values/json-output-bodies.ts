// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9239) The growing buffer that the writer of plain data (`json-plain-bodies.ts`) puts its text into. */
import type { FuncHandle, LocalDef, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  counterLoopInstrs,
  i32Const as n,
  i32Local,
  i64Const,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  recordGet,
  recordSet,
} from "./emit-idioms.js";
import { qQuoteBuilders } from "./json-bodies.js";
import {
  NATIVE_STR_FIELD_LEN,
  flatStringField,
  nativeStringBoundsInstrs,
  type NativeStringLayout,
} from "./string-layouts.js";
import { copyFlat } from "./string-unit-copy.js";

export type JsonWriterDefinition = { locals: LocalDef[]; body: NeutralInstr[] };
type Definition = JsonWriterDefinition;
const I32: ValType = { kind: "i32" };
const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });

/** The writer's state: the text so far, and a stack on which each open object keeps the order of its entries. */
const OUTPUT_FIELD = Object.freeze({ data: 0, length: 1, order: 2, top: 3 } as const);
export const createJsonOutputType = (data: TypeHandle, order: TypeHandle): TypeDef => ({
  kind: "struct",
  name: "$JsonOutput",
  fields: [
    { name: "data", type: { kind: "ref", typeIdx: data }, mutable: true },
    { name: "length", type: I32, mutable: true },
    { name: "order", type: { kind: "ref", typeIdx: order }, mutable: true },
    { name: "top", type: I32, mutable: true },
  ],
});

export interface JsonOutputOperands {
  readonly strings: Pick<NativeStringLayout, "anyStrTypeIdx" | "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;
  readonly output: TypeHandle;
  readonly flatten: FuncHandle;
  /** The functions below, each by its builder's name. */
  readonly room: FuncHandle;
  readonly units: FuncHandle;
  readonly append: FuncHandle;
  readonly integer: FuncHandle;
  readonly string: FuncHandle;
}

export const outputField = (d: JsonOutputOperands, out: number, field: keyof typeof OUTPUT_FIELD): NeutralInstr[] => [
  get(out),
  recordGet(d.output, OUTPUT_FIELD[field]),
];
export const writeOutputField = (
  d: JsonOutputOperands,
  out: number,
  field: keyof typeof OUTPUT_FIELD,
  value: readonly NeutralInstr[],
): NeutralInstr[] => [get(out), ...value, recordSet(d.output, OUTPUT_FIELD[field])];

/** `(output, more) -> data`: the text's buffer, with room for `more` code units behind the text. */
export function buildJsonRoom(d: JsonOutputOperands): Definition {
  const [out, more] = [0, 1];
  const type = d.strings.nativeStrDataTypeIdx;
  const { at, locals } = localSlotTable(2, {
    needed: i32Local("needed"),
    larger: { name: "larger", type: nullableRef(type) },
  });
  return {
    locals,
    body: [
      ...outputField(d, out, "length"),
      get(more),
      { op: "i32.add" },
      tee(at.needed),
      ...outputField(d, out, "data"),
      { op: "sequence.length" },
      { op: "i32.gt_u" },
      ifEmpty<NeutralInstr>([
        get(at.needed),
        n(1),
        { op: "i32.shl" },
        { op: "sequence.new_default", type },
        tee(at.larger),
        n(0),
        ...outputField(d, out, "data"),
        n(0),
        ...outputField(d, out, "length"),
        { op: "sequence.copy", to: type, from: type },
        ...writeOutputField(d, out, "data", [get(at.larger), { op: "object.non_null" }]),
      ]),
      ...outputField(d, out, "data"),
    ],
  };
}

/** `(output, text, count) -> ()`: the first `count` bytes of `text`, the lowest one first, each a code unit. */
export function buildJsonUnits(d: JsonOutputOperands): Definition {
  const [out, text, count] = [0, 1, 2];
  const type = d.strings.nativeStrDataTypeIdx;
  const { at, locals } = localSlotTable(3, {
    data: { name: "data", type: nullableRef(type) },
    length: i32Local("length"),
  });
  return {
    locals,
    body: [
      get(out),
      get(count),
      call(d.room),
      set(at.data),
      ...outputField(d, out, "length"),
      set(at.length),
      ...writeOutputField(d, out, "length", [get(at.length), get(count), { op: "i32.add" }]),
      blockLoop<NeutralInstr>([
        get(at.data),
        get(at.length),
        get(text),
        { op: "i32.wrap_i64" },
        n(0xff),
        { op: "i32.and" },
        { op: "sequence.set", type },
        ...increment(at.length),
        get(text),
        i64Const(8n),
        { op: "i64.shr_u" },
        tee(text),
        i64Const(0n),
        { op: "i64.ne" },
        { op: "br_if", depth: 0 },
      ]),
    ],
  };
}

/** Writes the ASCII `text`, at most eight characters. */
export const units = (d: JsonOutputOperands, out: number, text: string): NeutralInstr[] => [
  get(out),
  i64Const([...text].reduceRight((packed, unit) => (packed << 8n) | BigInt(unit.charCodeAt(0)), 0n)),
  n(text.length),
  call(d.units),
];

/** `(output, text) -> ()`: the string `text` as it is. */
export function buildJsonAppend(d: JsonOutputOperands): Definition {
  const [out, text] = [0, 1];
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: strDataTypeIdx } = d.strings;
  const { at, locals } = localSlotTable(2, {
    flat: { name: "flat", type: nullableRef(strTypeIdx) },
    count: i32Local("count"),
    data: { name: "data", type: nullableRef(strDataTypeIdx) },
    at: i32Local("at"),
    source: { name: "source", type: nullableRef(strDataTypeIdx) },
    from: i32Local("from"),
    cursor: i32Local("cursor"),
  });
  return {
    locals,
    body: [
      get(text),
      call(d.flatten),
      objectAs(strTypeIdx),
      set(at.flat),
      ...flatStringField(at.flat, strTypeIdx, NATIVE_STR_FIELD_LEN),
      set(at.count),
      get(out),
      get(at.count),
      call(d.room),
      set(at.data),
      ...outputField(d, out, "length"),
      set(at.at),
      ...copyFlat({ strTypeIdx, strDataTypeIdx }, at.flat, at.count, at),
      ...writeOutputField(d, out, "length", [get(at.at), get(at.count), { op: "i32.add" }]),
    ],
  };
}

/** `(output, value) -> ()`: the digits of an int32. */
export function buildJsonInteger(d: JsonOutputOperands): Definition {
  const [out, value] = [0, 1];
  const type = d.strings.nativeStrDataTypeIdx;
  const { at, locals } = localSlotTable(2, {
    rest: i32Local("rest"),
    size: i32Local("size"),
    data: { name: "data", type: nullableRef(type) },
    to: i32Local("to"),
  });
  const sign: NeutralInstr[] = [get(value), n(31), { op: "i32.shr_s" }];
  /** Without its sign, unsigned: also right for -2^31. */
  const magnitude: NeutralInstr[] = [get(value), ...sign, { op: "i32.xor" }, ...sign, { op: "i32.sub" }];
  const dropDigit: NeutralInstr[] = [get(at.rest), n(10), { op: "i32.div_u" }, tee(at.rest)];
  return {
    locals,
    body: [
      ...magnitude,
      set(at.rest),
      blockLoop<NeutralInstr>([...increment(at.size), ...dropDigit, { op: "br_if", depth: 0 }]),
      get(out),
      get(at.size),
      n(1),
      { op: "i32.add" },
      call(d.room),
      set(at.data),
      ...sign,
      ifEmpty<NeutralInstr>([
        get(at.data),
        ...outputField(d, out, "length"),
        n("-".charCodeAt(0)),
        { op: "sequence.set", type },
        ...increment(at.size),
      ]),
      ...outputField(d, out, "length"),
      get(at.size),
      { op: "i32.add" },
      set(at.to),
      ...writeOutputField(d, out, "length", [get(at.to)]),
      ...magnitude,
      set(at.rest),
      blockLoop<NeutralInstr>([
        ...increment(at.to, -1),
        get(at.data),
        get(at.to),
        get(at.rest),
        n(10),
        { op: "i32.rem_u" },
        n("0".charCodeAt(0)),
        { op: "i32.add" },
        { op: "sequence.set", type },
        ...dropDigit,
        { op: "br_if", depth: 0 },
      ]),
    ],
  };
}

const QUOTE = '"'.charCodeAt(0);
const BACKSLASH = "\\".charCodeAt(0);

/**
 * `(output, text, before, after) -> ()`: the quoted string `text`, between the code units `before` and `after` where they
 * are not 0. The units that stand for themselves are written here, any other one as `JSON.stringify` quotes it.
 */
export function buildJsonString(d: JsonOutputOperands): Definition {
  const [out, text, before, after] = [0, 1, 2, 3];
  const { nativeStrTypeIdx: strTypeIdx, nativeStrDataTypeIdx: type } = d.strings;
  const { at, locals } = localSlotTable(4, {
    flat: { name: "flat", type: nullableRef(strTypeIdx) },
    data: { name: "data", type: nullableRef(type) },
    off: i32Local("off"),
    i: i32Local("i"),
    end: i32Local("end"),
    out: { name: "to", type: nullableRef(type) },
    w: i32Local("w"),
    c: i32Local("c"),
    nb: i32Local("nb"),
  });
  const put = (unit: readonly NeutralInstr[]): NeutralInstr[] => [
    get(at.out),
    get(at.w),
    ...unit,
    { op: "sequence.set", type },
    ...increment(at.w),
  ];
  const optional = (unit: number): NeutralInstr[] => [get(unit), ifEmpty(put([get(unit)]))];
  /** Room for the string from `i` on, if it holds no escape, two quotes, `before` and `after`, and one escape. */
  const reserve: NeutralInstr[] = [
    get(out),
    get(at.end),
    get(at.i),
    { op: "i32.sub" },
    n(10),
    { op: "i32.add" },
    call(d.room),
    set(at.out),
  ];
  const isPlain: NeutralInstr[] = [
    get(at.c),
    n(BACKSLASH),
    { op: "i32.gt_u" },
    {
      op: "if",
      blockType: { kind: "val", type: I32 },
      then: [get(at.c), n(0xf800), { op: "i32.and" }, n(0xd800), { op: "i32.ne" }],
      else: [
        get(at.c),
        n(0x20),
        { op: "i32.ge_u" },
        ...[QUOTE, BACKSLASH].flatMap((unit): NeutralInstr[] => [
          get(at.c),
          n(unit),
          { op: "i32.ne" },
          { op: "i32.and" },
        ]),
      ],
    },
  ];
  return {
    locals,
    body: [
      get(text),
      call(d.flatten),
      objectAs(strTypeIdx),
      set(at.flat),
      ...nativeStringBoundsInstrs(strTypeIdx, at.flat, at.data, at.off, at.end),
      get(at.off),
      set(at.i),
      ...reserve,
      ...outputField(d, out, "length"),
      set(at.w),
      ...optional(before),
      ...put([n(QUOTE)]),
      ...counterLoopInstrs<NeutralInstr>({
        i: at.i,
        bound: [get(at.end)],
        body: [
          get(at.data),
          get(at.i),
          { op: "sequence.get_unsigned", type },
          set(at.c),
          ...isPlain,
          ifEmpty(put([get(at.c)]), [
            ...writeOutputField(d, out, "length", [get(at.w)]),
            ...reserve,
            ...qQuoteBuilders(type, at).fillCharDispatch,
          ]),
        ],
      }),
      ...put([n(QUOTE)]),
      ...optional(after),
      ...writeOutputField(d, out, "length", [get(at.w)]),
    ],
  };
}
