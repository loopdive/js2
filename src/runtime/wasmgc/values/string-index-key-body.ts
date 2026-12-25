// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle, GlobalHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { i32Const as n, ifEmpty, localGet as get, localSet as set, nullableRef } from "./emit-idioms.js";

export const SMALL_INDEX_KEY_COUNT = 16;
/** How many whole numbers from 0 keep their text once it was asked for: counters and small keys repeat. */
export const KEPT_INDEX_TEXT_COUNT = 1024;
/** The global with those texts. */
export const KEPT_INDEX_TEXTS = "__index_texts";

interface IndexKeyCache {
  readonly arrayType: TypeHandle;
  readonly global: GlobalHandle;
}
interface Definition {
  locals: LocalDef[];
  body: NeutralInstr[];
}

/** The arithmetic of a digit loop over an unsigned integer, whose remaining value decides whether the loop repeats. */
interface DigitArithmetic {
  readonly type: "i32" | "i64";
  readonly quotient: PlainInstr[];
  readonly digit: PlainInstr[];
  readonly repeats: PlainInstr[];
}
const NARROW: DigitArithmetic = {
  type: "i32",
  quotient: [n(10), { op: "i32.div_u" }],
  digit: [n(10), { op: "i32.rem_u" }],
  repeats: [],
};
const WIDE: DigitArithmetic = {
  type: "i64",
  quotient: [{ op: "i64.const", value: 10n }, { op: "i64.div_u" }],
  digit: [{ op: "i64.const", value: 10n }, { op: "i64.rem_u" }, { op: "i32.wrap_i64" }],
  repeats: [{ op: "i64.const", value: 0n }, { op: "i64.ne" }],
};

/** The decimal text of the integer `value` pushes, as a flat string, after the one parameter. */
function decimalText(flatType: number, dataType: number, integer: DigitArithmetic, value: PlainInstr[]): Definition {
  if (![flatType, dataType].every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff))
    throw Error("String index key: invalid physical types");
  const [REMAINING, DIGITS, CURSOR, DATA] = [1, 2, 3, 4];
  return {
    locals: [
      { name: "remaining", type: { kind: integer.type } },
      ...["digits", "cursor"].map((name): LocalDef => ({ name, type: { kind: "i32" } })),
      { name: "data", type: { kind: "ref", typeIdx: dataType } },
    ],
    body: [
      ...value,
      set(REMAINING),
      n(0),
      set(DIGITS),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(DIGITS),
          n(1),
          { op: "i32.add" },
          set(DIGITS),
          get(REMAINING),
          ...integer.quotient,
          { op: "local.tee", index: REMAINING },
          ...integer.repeats,
          { op: "br_if", depth: 0 },
        ],
      },
      get(DIGITS),
      { op: "sequence.new_default", type: dataType },
      set(DATA),
      ...value,
      set(REMAINING),
      get(DIGITS),
      set(CURSOR),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          get(CURSOR),
          n(1),
          { op: "i32.sub" },
          set(CURSOR),
          get(DATA),
          get(CURSOR),
          get(REMAINING),
          ...integer.digit,
          n(48),
          { op: "i32.add" },
          { op: "sequence.set", type: dataType },
          get(REMAINING),
          ...integer.quotient,
          set(REMAINING),
          get(CURSOR),
          { op: "br_if", depth: 0 },
        ],
      },
      get(DIGITS),
      n(0),
      get(DATA),
      { op: "record.new", type: flatType },
    ],
  };
}
const AS_KEY: NeutralInstr = { op: "value.from_object" };

/** ToString for unsigned integer property indices. */
export function buildStringIndexKeyDefinition(flatType: number, dataType: number, cache?: IndexKeyCache): Definition {
  const { locals, body } = decimalText(flatType, dataType, NARROW, [get(0)]);
  return { locals, body: [...(cache ? smallIndexKey(cache) : []), ...body, AS_KEY] };
}

/**
 * (#8552) ToString of an integral f64 from 0 to 2^53 - 1: below 2^32 `indexKey`'s answer, which also takes -0 to "0".
 */
export function buildNumberIndexKeyDefinition(flatType: number, dataType: number, indexKey: FuncHandle): Definition {
  const wide = decimalText(flatType, dataType, WIDE, [get(0), { op: "i64.trunc_sat_f64_s" }]);
  const narrow = 1 + wide.locals.length;
  return {
    locals: [...wide.locals, { name: "narrow", type: { kind: "i32" } }],
    body: [
      get(0),
      { op: "i32.trunc_sat_f64_u" },
      { op: "local.tee", index: narrow },
      { op: "f64.convert_i32_u" },
      get(0),
      { op: "f64.eq" },
      ifEmpty<NeutralInstr>([get(narrow), { op: "call", funcIdx: indexKey }, { op: "return" }]),
      ...wide.body,
      AS_KEY,
    ],
  };
}

/** The pool holds primitive String values and cannot change the property's key semantics. */
function smallIndexKey(cache: IndexKeyCache): NeutralInstr[] {
  return [
    get(0),
    n(SMALL_INDEX_KEY_COUNT),
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "global.get", index: cache.global },
        get(0),
        { op: "sequence.get", type: cache.arrayType },
        { op: "value.from_object" },
        { op: "return" },
      ],
    },
  ];
}

/** The text of an unsigned integer. `texts` holds nullable flat strings and starts out empty. */
export function buildIndexTextDefinition(flatType: number, dataType: number, texts: IndexKeyCache): Definition {
  const { locals, body } = decimalText(flatType, dataType, NARROW, [get(0)]);
  const text = 1 + locals.length;
  const entry: NeutralInstr[] = [{ op: "global.get", index: texts.global }, get(0)];
  const ifKept = (then: NeutralInstr[]): NeutralInstr[] => [
    get(0),
    n(KEPT_INDEX_TEXT_COUNT),
    { op: "i32.lt_u" },
    ifEmpty(then),
  ];
  const answer: NeutralInstr[] = [get(text), { op: "object.non_null" }];
  return {
    locals: [...locals, { name: "text", type: nullableRef(flatType) }],
    body: [
      ...ifKept([
        ...entry,
        { op: "sequence.get", type: texts.arrayType },
        set(text),
        get(text),
        { op: "object.is_null" },
        { op: "i32.eqz" },
        ifEmpty<NeutralInstr>([...answer, { op: "return" }]),
      ]),
      ...body,
      set(text),
      ...ifKept([...entry, get(text), { op: "sequence.set", type: texts.arrayType }]),
      ...answer,
    ],
  };
}
