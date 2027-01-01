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
import { quoteSteps } from "./json-bodies.js";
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

/**
 * The writer's state: the text so far, a stack on which each open object keeps the order of its entries, and the last
 * prototype that turned out to give its objects no `toJSON`. No code of the program runs before the text is finished.
 */
const OUTPUT_FIELD = Object.freeze({ data: 0, length: 1, order: 2, top: 3, prototype: 4 } as const);
export const createJsonOutputType = (data: TypeHandle, order: TypeHandle, object: TypeHandle): TypeDef => ({
  kind: "struct",
  name: "$JsonOutput",
  fields: [
    { name: "data", type: { kind: "ref", typeIdx: data }, mutable: true },
    { name: "length", type: I32, mutable: true },
    { name: "order", type: { kind: "ref", typeIdx: order }, mutable: true },
    { name: "top", type: I32, mutable: true },
    { name: "prototype", type: { kind: "ref", typeIdx: object }, mutable: true },
  ],
});

export interface JsonOutputOperands {
  readonly strings: Pick<NativeStringLayout, "anyStrTypeIdx" | "nativeStrTypeIdx" | "nativeStrDataTypeIdx">;
  readonly output: TypeHandle;
  readonly flatten: FuncHandle;
  /** The functions below, each by its builder's name. */
  readonly room: FuncHandle;
  readonly units: FuncHandle;
  readonly unit: FuncHandle;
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

const LONGEST_WORD = "false".length;
/**
 * `(output, text, count) -> ()`: the first `count` bytes of `text`, the lowest one first, each a code unit. It writes as
 * many as the longest word has, without a loop: what follows is overwritten, or stands behind the end of the text.
 */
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
      n(LONGEST_WORD),
      call(d.room),
      set(at.data),
      ...outputField(d, out, "length"),
      set(at.length),
      ...Array.from({ length: LONGEST_WORD }, (_, i): NeutralInstr[] => [
        get(at.data),
        get(at.length),
        n(i),
        { op: "i32.add" },
        get(text),
        i64Const(BigInt(8 * i)),
        { op: "i64.shr_u" },
        { op: "i32.wrap_i64" },
        n(0xff),
        { op: "i32.and" },
        { op: "sequence.set", type },
      ]).flat(),
      ...writeOutputField(d, out, "length", [get(at.length), get(count), { op: "i32.add" }]),
    ],
  };
}

/** `(output, unit) -> ()`: one code unit. */
export function buildJsonUnit(d: JsonOutputOperands): Definition {
  const [out, unit] = [0, 1];
  return {
    locals: [],
    body: [
      get(out),
      n(1),
      call(d.room),
      ...outputField(d, out, "length"),
      get(unit),
      { op: "sequence.set", type: d.strings.nativeStrDataTypeIdx },
      ...writeOutputField(d, out, "length", [...outputField(d, out, "length"), n(1), { op: "i32.add" }]),
    ],
  };
}

/** Writes the ASCII `text`, at most as long as the longest word. */
export const units = (d: JsonOutputOperands, out: number, text: string): NeutralInstr[] =>
  text.length === 1
    ? [get(out), n(text.charCodeAt(0)), call(d.unit)]
    : [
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
      get(value),
      n(10),
      { op: "i32.lt_u" },
      ifEmpty<NeutralInstr>([
        get(out),
        get(value),
        n("0".charCodeAt(0)),
        { op: "i32.add" },
        call(d.unit),
        { op: "return" },
      ]),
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
  const { put, isPlain, writeEscaped } = quoteSteps(type, at);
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
          ifEmpty(put([get(at.c)]), [...writeOutputField(d, out, "length", [get(at.w)]), ...reserve, ...writeEscaped]),
        ],
      }),
      ...put([n(QUOTE)]),
      ...optional(after),
      ...writeOutputField(d, out, "length", [get(at.w)]),
    ],
  };
}
