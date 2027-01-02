// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Pure Wasm JSON grammar. The caller supplies the active realm's constructors,
 * own-data-property writer, array append operation, and SyntaxError throw. */
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { jsonStringBody } from "./json-parse-string.js";
import { ifEmpty, increment } from "./emit-idioms.js";
import { JSON_CURSOR_FIELD } from "./json-parse-cursor.js";

/** The correctly rounded conversions of `decimal-fast-binary64.ts`. */
interface DecimalConversions {
  /** `(mantissa, exponent)` to a double, or NaN where it cannot tell the rounding. */
  readonly fast: number;
  /** `(data, start, end)` of a validated number to its double. */
  readonly fromSpan: number;
}

export interface JsonParseBindings {
  readonly jsonPTypeIdx: number;
  readonly strDataTypeIdx: number;
  readonly strTypeIdx: number;
  readonly anyStrTypeIdx: number;
  readonly boxBoolTypeIdx: number;
  /** Takes whether to keep records. */
  readonly createObject: number;
  readonly defineOwnProperty: number;
  /** Takes whether to keep records. */
  readonly createArray: number;
  /** Takes the array, the value and its index. */
  readonly appendElement: number;
  /** Wraps a value with its source span, where the cursor keeps records. */
  readonly finishRecord: number;
  readonly decimal: DecimalConversions;
  /** The canonical box of a number, which may not be a record. */
  readonly boxNumber: number;
  readonly flattenIdx: number;
  readonly valueFuncIdx: number;
  readonly strParseFuncIdx: number;
  /** Reads a property name. */
  readonly nameFuncIdx: number;
  /** Throws the SyntaxError about the text of the cursor on the stack. */
  readonly refuse: readonly NeutralInstr[];
}
interface Definition {
  locals: LocalDef[];
  body: NeutralInstr[];
}
const i32: ValType = { kind: "i32" },
  f64: ValType = { kind: "f64" },
  anyref: ValType = { kind: "anyref" },
  externref: ValType = { kind: "externref" };
const V_P = 0; // anyref (the $JsonP, re-cast on entry)
const V_PS = 1; // ref $JsonP (cast result)
const V_DATA = 2; // ref $strData
const V_POS = 3; // i32 cursor
const V_END = 4; // i32
const V_C = 5; // i32 current code unit
const V_OBJ = 6; // externref (object/array under construction)
const V_KEY = 7; // ref $NativeString (object key)
const V_VAL = 8; // anyref (recursive child)
const V_NUM = 9; // f64
const V_MANT = 10; // i64
const V_SIGN = 11; // f64
const V_EXP = 12; // i32
const V_EXPSIGN = 13; // i32
const V_EXPMAG = 14; // i32
const V_INDEX = 15,
  V_START = 16;

const ADVANCE = increment(V_POS);

function valueCursor(b: JsonParseBindings) {
  const { jsonPTypeIdx, strDataTypeIdx, boxBoolTypeIdx } = b;
  const refuse: NeutralInstr[] = [{ op: "local.get", index: V_P }, ...b.refuse];
  // p (anyref) → ref $JsonP in V_PS, done once at entry.
  const castP: NeutralInstr[] = [
    { op: "local.get", index: V_P },
    { op: "object.as", type: jsonPTypeIdx },
    { op: "local.set", index: V_PS },
  ];
  const loadPos: NeutralInstr[] = [
    { op: "local.get", index: V_PS },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.position },
    { op: "local.set", index: V_POS },
  ];
  const storePos: NeutralInstr[] = [
    { op: "local.get", index: V_PS },
    { op: "local.get", index: V_POS },
    { op: "record.set", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.position },
  ];
  const loadC: NeutralInstr[] = [
    { op: "local.get", index: V_DATA },
    { op: "local.get", index: V_POS },
    { op: "sequence.get_unsigned", type: strDataTypeIdx },
    { op: "local.set", index: V_C },
  ];
  /** Reads the code unit at the position; refuses the end of the text. */
  const nextUnit: NeutralInstr[] = [
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    ifEmpty(refuse),
    ...loadC,
  ];
  const capture: NeutralInstr[] = [
    { op: "local.get", index: V_PS },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.capture },
  ];
  const cEqV = (code: number): NeutralInstr[] => [
    { op: "local.get", index: V_C },
    { op: "i32.const", value: code },
    { op: "i32.eq" },
  ];

  const skipWsV: NeutralInstr[] = [
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: V_POS },
            { op: "local.get", index: V_END },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            ...loadC,
            ...cEqV(32),
            ...cEqV(9),
            { op: "i32.or" },
            ...cEqV(10),
            { op: "i32.or" },
            ...cEqV(13),
            { op: "i32.or" },
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            ...ADVANCE,
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];

  // Expect data[pos]==code then advance; mismatch/EOF → SyntaxError.
  const expectChar = (code: number): NeutralInstr[] => [
    ...nextUnit,
    ...cEqV(code),
    { op: "i32.eqz" },
    ifEmpty(refuse),
    ...ADVANCE,
  ];

  // Match a literal keyword (true/false/null) at pos; advance, else SyntaxError.
  const matchKeyword = (word: string): NeutralInstr[] => {
    const out: NeutralInstr[] = [];
    for (let k = 0; k < word.length; k++) {
      out.push(...nextUnit, ...cEqV(word.charCodeAt(k)), { op: "i32.eqz" }, ifEmpty(refuse), ...ADVANCE);
    }
    return out;
  };

  // Primitive box helpers (leave an `anyref` on the stack). Numbers/booleans use
  // the standalone boxed structs so object/array member reads unbox them; JSON
  // `null` becomes a null eqref (reads back as `null`, distinct from a missing
  // property which reads `undefined`).
  const boxNullAny: NeutralInstr[] = [{ op: "object.null", type: COMPARABLE_OBJECT }];
  const boxBoolAny = (v: number): NeutralInstr[] => [
    { op: "i32.const", value: v },
    { op: "record.new", type: boxBoolTypeIdx },
  ];
  const boxF64AnyFromLocal = (local: number): NeutralInstr[] => [
    { op: "local.get", index: local },
    { op: "call", funcIdx: b.boxNumber },
    { op: "value.to_object" },
  ];

  // (#2721) JSON number-grammar guards (§25.5.1 / JSON.org `number`). Host
  // `JSON.parse` rejects a leading zero followed by another digit ("01") and a
  // decimal point with no following digit ("1."); the hand-written parser below
  // was too permissive and silently accepted both. These reusable NeutralInstr[]
  // blocks throw a standalone `SyntaxError` to match.
  //
  // integerStartGuard: cursor is at the first integer digit (after the optional
  // '-'). The JSON grammar requires `int = "0" / (digit1-9 *DIGIT)`, so:
  //   (1) EOF here is invalid (a lone "-") → SyntaxError. This ALSO keeps the
  //       guard bounds-safe — `loadC` below reads `data[V_POS]`, which would
  //       trap out-of-bounds for a lone "-" where V_POS has reached V_END.
  //   (2) a non-digit here is invalid → SyntaxError.
  //   (3) a leading '0' (48) followed by another digit ("01") is invalid.
  // Leaves V_C clobbered (the integer loop re-loads it); touches no other state.
  const integerStartGuard: NeutralInstr[] = [
    // (1) EOF → SyntaxError. (2) first integer char must be a digit.
    ...nextUnit,
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 48 },
    { op: "i32.lt_s" },
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 57 },
    { op: "i32.gt_s" },
    { op: "i32.or" }, // not a digit
    ifEmpty(refuse),
    // (3) leading zero followed by another digit → SyntaxError. V_C still holds
    //     data[V_POS] from the loadC above.
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 48 },
    { op: "i32.eq" }, // data[V_POS] == '0'
    { op: "local.get", index: V_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.get", index: V_END },
    { op: "i32.lt_s" }, // V_POS+1 < V_END (a next char exists)
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: V_DATA },
        { op: "local.get", index: V_POS },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "sequence.get_unsigned", type: strDataTypeIdx },
        { op: "local.set", index: V_C }, // V_C = data[V_POS+1]
        { op: "local.get", index: V_C },
        { op: "i32.const", value: 48 },
        { op: "i32.ge_s" },
        { op: "local.get", index: V_C },
        { op: "i32.const", value: 57 },
        { op: "i32.le_s" },
        { op: "i32.and" }, // next char is a digit
        ifEmpty(refuse),
      ],
    },
  ];

  // digitRequiredGuard: at least one DIGIT is required at the cursor, else
  // SyntaxError. Used after the '.' (`frac = "." 1*DIGIT` — rejects "1.",
  // "1.e5") and after the exponent 'e'/'E' + optional sign (`exp = e [sign]
  // 1*DIGIT` — rejects "1e", "1e+"). EOF here is also invalid. Leaves V_C
  // clobbered (the following digit loop re-loads it).
  const digitRequiredGuard: NeutralInstr[] = [
    ...nextUnit, // V_C = data[V_POS]
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 48 },
    { op: "i32.lt_s" },
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 57 },
    { op: "i32.gt_s" },
    { op: "i32.or" }, // not a digit
    ifEmpty(refuse),
  ];

  // number parser (cursor at '-'/digit) → f64 in V_NUM; advances V_POS.
  return {
    refuse,
    nextUnit,
    capture,
    castP,
    loadPos,
    storePos,
    loadC,
    cEqV,
    skipWsV,
    expectChar,
    matchKeyword,
    boxNullAny,
    boxBoolAny,
    boxF64AnyFromLocal,
    integerStartGuard,
    digitRequiredGuard,
  };
}

function numberExponent(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): NeutralInstr[] {
  const { loadC, cEqV, digitRequiredGuard } = cursor;
  return [
    // exponent
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...loadC,
        ...cEqV(101),
        ...cEqV(69),
        { op: "i32.or" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...ADVANCE,
            { op: "i32.const", value: 1 },
            { op: "local.set", index: V_EXPSIGN },
            { op: "local.get", index: V_POS },
            { op: "local.get", index: V_END },
            { op: "i32.lt_s" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...loadC,
                ...cEqV(45),
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [{ op: "i32.const", value: -1 }, { op: "local.set", index: V_EXPSIGN }, ...ADVANCE],
                  else: [
                    ...cEqV(43),
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [...ADVANCE],
                    },
                  ],
                },
              ],
            },
            { op: "i32.const", value: 0 },
            { op: "local.set", index: V_EXPMAG },
            // (#2721) Require ≥1 exponent digit ("1e", "1e+" are invalid).
            ...digitRequiredGuard,
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: V_POS },
                    { op: "local.get", index: V_END },
                    { op: "i32.ge_s" },
                    { op: "br_if", depth: 1 },
                    ...loadC,
                    { op: "local.get", index: V_C },
                    { op: "i32.const", value: 48 },
                    { op: "i32.lt_s" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: V_C },
                    { op: "i32.const", value: 57 },
                    { op: "i32.gt_s" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: V_EXPMAG },
                    { op: "i32.const", value: 10 },
                    { op: "i32.mul" },
                    { op: "local.get", index: V_C },
                    { op: "i32.const", value: 48 },
                    { op: "i32.sub" },
                    { op: "i32.add" },
                    { op: "local.set", index: V_EXPMAG },
                    ...ADVANCE,
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
            { op: "local.get", index: V_EXP },
            { op: "local.get", index: V_EXPSIGN },
            { op: "local.get", index: V_EXPMAG },
            { op: "i32.mul" },
            { op: "i32.add" },
            { op: "local.set", index: V_EXP },
          ],
        },
      ],
    },
  ];
}

/** So many digits always make a 64-bit integer. */
const EXACT_DIGITS = 19;

/** (#9239) The correctly rounded number into V_NUM: `fast` where its digits are few, and where that cannot tell `fromSpan`. */
function scaleRoundedNumber({ fast, fromSpan }: DecimalConversions): NeutralInstr[] {
  return [
    { op: "f64.const", value: NaN },
    { op: "local.set", index: V_NUM },
    // An exponent may be too large for the count of it. A text with a decimal point has one digit less.
    { op: "local.get", index: V_EXPSIGN },
    { op: "i32.eqz" },
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_START },
    { op: "i32.sub" },
    { op: "local.get", index: V_EXP },
    { op: "i32.const", value: 31 },
    { op: "i32.shr_s" },
    { op: "i32.add" },
    { op: "i32.const", value: EXACT_DIGITS },
    { op: "i32.le_s" },
    { op: "i32.and" },
    ifEmpty<NeutralInstr>([
      { op: "local.get", index: V_MANT },
      { op: "local.get", index: V_EXP },
      { op: "call", funcIdx: fast },
      { op: "local.get", index: V_SIGN },
      { op: "f64.mul" },
      { op: "local.set", index: V_NUM },
    ]),
    { op: "local.get", index: V_NUM },
    { op: "local.get", index: V_NUM },
    { op: "f64.ne" },
    ifEmpty<NeutralInstr>([
      { op: "local.get", index: V_DATA },
      { op: "local.get", index: V_START },
      { op: "local.get", index: V_POS },
      { op: "call", funcIdx: fromSpan },
      { op: "local.set", index: V_NUM },
    ]),
  ];
}

/** Appends the digit to the 64-bit integer of the digits. */
const APPEND_DIGIT: NeutralInstr[] = [
  { op: "local.get", index: V_MANT },
  { op: "i64.const", value: 10n },
  { op: "i64.mul" },
  { op: "local.get", index: V_C },
  { op: "i32.const", value: 48 },
  { op: "i32.sub" },
  { op: "i64.extend_i32_u" },
  { op: "i64.add" },
  { op: "local.set", index: V_MANT },
];

function parseNumber(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): NeutralInstr[] {
  const { loadC, cEqV, integerStartGuard, digitRequiredGuard } = cursor;
  return [
    { op: "local.get", index: V_POS },
    { op: "local.set", index: V_START },
    { op: "f64.const", value: 1 },
    { op: "local.set", index: V_SIGN },
    { op: "i64.const", value: 0n },
    { op: "local.set", index: V_MANT },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: V_EXP },
    ...loadC,
    ...cEqV(45),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "f64.const", value: -1 }, { op: "local.set", index: V_SIGN }, ...ADVANCE],
    },
    // (#2721) Require an integer digit (reject lone "-"); reject a leading zero
    // followed by another digit ("01").
    ...integerStartGuard,
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: V_POS },
            { op: "local.get", index: V_END },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            ...loadC,
            { op: "local.get", index: V_C },
            { op: "i32.const", value: 48 },
            { op: "i32.lt_s" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: V_C },
            { op: "i32.const", value: 57 },
            { op: "i32.gt_s" },
            { op: "br_if", depth: 1 },
            ...APPEND_DIGIT,
            ...ADVANCE,
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // fraction
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...loadC,
        ...cEqV(46),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...ADVANCE,
            // (#2721) Require ≥1 digit after the decimal point ("1." is invalid).
            ...digitRequiredGuard,
            {
              op: "block",
              blockType: { kind: "empty" },
              body: [
                {
                  op: "loop",
                  blockType: { kind: "empty" },
                  body: [
                    { op: "local.get", index: V_POS },
                    { op: "local.get", index: V_END },
                    { op: "i32.ge_s" },
                    { op: "br_if", depth: 1 },
                    ...loadC,
                    { op: "local.get", index: V_C },
                    { op: "i32.const", value: 48 },
                    { op: "i32.lt_s" },
                    { op: "br_if", depth: 1 },
                    { op: "local.get", index: V_C },
                    { op: "i32.const", value: 57 },
                    { op: "i32.gt_s" },
                    { op: "br_if", depth: 1 },
                    ...APPEND_DIGIT,
                    { op: "local.get", index: V_EXP },
                    { op: "i32.const", value: 1 },
                    { op: "i32.sub" },
                    { op: "local.set", index: V_EXP },
                    ...ADVANCE,
                    { op: "br", depth: 0 },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    ...numberExponent(b, cursor),
    ...scaleRoundedNumber(b.decimal),
  ];
}

function parseObject(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): NeutralInstr[] {
  const { createObject, defineOwnProperty, valueFuncIdx, nameFuncIdx } = b;
  const { refuse, nextUnit, capture, loadPos, storePos, cEqV, skipWsV, expectChar } = cursor;
  return [
    ...ADVANCE,
    ...storePos,
    ...capture,
    { op: "call", funcIdx: createObject },
    { op: "local.set", index: V_OBJ },
    ...skipWsV,
    ...storePos,
    ...nextUnit,
    ...cEqV(125), // '}'
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...ADVANCE, ...storePos],
      else: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                ...skipWsV,
                ...storePos,
                // key = __json_parse_str(p)
                { op: "local.get", index: V_P },
                { op: "call", funcIdx: nameFuncIdx },
                { op: "local.set", index: V_KEY },
                ...loadPos,
                ...skipWsV,
                ...storePos,
                ...expectChar(58),
                ...storePos,
                // val = __json_parse_value(p)
                { op: "local.get", index: V_P },
                { op: "call", funcIdx: valueFuncIdx },
                { op: "local.set", index: V_VAL },
                ...loadPos,
                // __extern_set(obj, key(externref), val(externref))
                { op: "local.get", index: V_OBJ },
                { op: "local.get", index: V_KEY },
                { op: "value.from_object" },
                { op: "local.get", index: V_VAL },
                { op: "value.from_object" },
                { op: "call", funcIdx: defineOwnProperty },
                ...skipWsV,
                ...storePos,
                ...nextUnit,
                ...cEqV(44), // ','
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...ADVANCE,
                    ...storePos,
                    { op: "br", depth: 1 }, // continue member loop
                  ],
                },
                ...cEqV(125), // '}'
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...ADVANCE,
                    ...storePos,
                    { op: "br", depth: 2 }, // break member loop
                  ],
                },
                ...refuse,
              ],
            },
          ],
        },
      ],
    },
    { op: "local.get", index: V_OBJ },
    { op: "value.to_object" },
  ];
}

function parseArray(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): NeutralInstr[] {
  const { createArray, appendElement, valueFuncIdx } = b;
  const { refuse, nextUnit, capture, loadPos, storePos, cEqV, skipWsV } = cursor;
  return [
    ...ADVANCE,
    ...storePos,
    ...capture,
    { op: "call", funcIdx: createArray },
    { op: "local.set", index: V_OBJ },
    ...skipWsV,
    ...storePos,
    ...nextUnit,
    ...cEqV(93), // ']'
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [...ADVANCE, ...storePos],
      else: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                ...storePos,
                { op: "local.get", index: V_P },
                { op: "call", funcIdx: valueFuncIdx },
                { op: "local.set", index: V_VAL },
                ...loadPos,
                { op: "local.get", index: V_OBJ },
                { op: "local.get", index: V_VAL },
                { op: "value.from_object" },
                { op: "local.get", index: V_INDEX },
                { op: "call", funcIdx: appendElement },
                ...increment(V_INDEX),
                ...skipWsV,
                ...storePos,
                ...nextUnit,
                ...cEqV(44), // ','
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...ADVANCE,
                    ...storePos,
                    { op: "br", depth: 1 }, // continue element loop
                  ],
                },
                ...cEqV(93), // ']'
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...ADVANCE,
                    ...storePos,
                    { op: "br", depth: 2 }, // break element loop
                  ],
                },
                ...refuse,
              ],
            },
          ],
        },
      ],
    },
    { op: "local.get", index: V_OBJ },
    { op: "value.to_object" },
  ];
}

function parseValue(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): NeutralInstr[] {
  const { jsonPTypeIdx, strParseFuncIdx } = b;
  const {
    refuse,
    nextUnit,
    castP,
    loadPos,
    storePos,
    cEqV,
    skipWsV,
    matchKeyword,
    boxNullAny,
    boxBoolAny,
    boxF64AnyFromLocal,
  } = cursor;
  const parseNumberV = parseNumber(b, cursor);
  const valueBody: NeutralInstr[] = [
    ...castP,
    { op: "local.get", index: V_PS },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.data },
    { op: "local.set", index: V_DATA },
    ...loadPos,
    { op: "local.get", index: V_PS },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.end },
    { op: "local.set", index: V_END },
    ...skipWsV,
    ...nextUnit,
    ...storePos,
    { op: "local.get", index: V_POS },
    { op: "local.set", index: V_START },
    // '{' → object
    ...cEqV(123),
    {
      op: "if",
      blockType: { kind: "val", type: anyref },
      then: parseObject(b, cursor),
      else: [
        // '[' → array
        ...cEqV(91),
        {
          op: "if",
          blockType: { kind: "val", type: anyref },
          then: parseArray(b, cursor),
          else: [
            // '"' → string value
            ...cEqV(34),
            {
              op: "if",
              blockType: { kind: "val", type: anyref },
              then: [
                { op: "local.get", index: V_P },
                { op: "call", funcIdx: strParseFuncIdx },
              ],
              else: [
                // 't' → true
                ...cEqV(116),
                {
                  op: "if",
                  blockType: { kind: "val", type: anyref },
                  then: [...matchKeyword("true"), ...storePos, ...boxBoolAny(1)],
                  else: [
                    // 'f' → false
                    ...cEqV(102),
                    {
                      op: "if",
                      blockType: { kind: "val", type: anyref },
                      then: [...matchKeyword("false"), ...storePos, ...boxBoolAny(0)],
                      else: [
                        // 'n' → null
                        ...cEqV(110),
                        {
                          op: "if",
                          blockType: { kind: "val", type: anyref },
                          then: [...matchKeyword("null"), ...storePos, ...boxNullAny],
                          else: [
                            // number: '-' or digit, else SyntaxError
                            ...cEqV(45),
                            { op: "local.get", index: V_C },
                            { op: "i32.const", value: 48 },
                            { op: "i32.ge_s" },
                            { op: "local.get", index: V_C },
                            { op: "i32.const", value: 57 },
                            { op: "i32.le_s" },
                            { op: "i32.and" },
                            { op: "i32.or" },
                            {
                              op: "if",
                              blockType: { kind: "val", type: anyref },
                              then: [...parseNumberV, ...storePos, ...boxF64AnyFromLocal(V_NUM)],
                              else: refuse,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  return [
    ...valueBody,
    { op: "local.set", index: V_VAL },
    ...cursor.capture,
    {
      op: "if",
      blockType: { kind: "val", type: anyref },
      then: [
        { op: "local.get", index: V_VAL },
        { op: "local.get", index: V_DATA },
        { op: "local.get", index: V_START },
        { op: "local.get", index: V_PS },
        { op: "record.get", type: b.jsonPTypeIdx, field: JSON_CURSOR_FIELD.position },
        { op: "call", funcIdx: b.finishRecord },
      ],
      else: [{ op: "local.get", index: V_VAL }],
    },
  ];
}

function parseText(b: JsonParseBindings): NeutralInstr[] {
  const { jsonPTypeIdx, strDataTypeIdx, strTypeIdx, anyStrTypeIdx, flattenIdx, valueFuncIdx } = b;
  const T_S = 0,
    T_FLAT = 2,
    T_P = T_FLAT + 1,
    T_RESULT = T_FLAT + 2,
    T_POS = T_FLAT + 3,
    T_END = T_FLAT + 4,
    T_DATA = T_FLAT + 5,
    T_C = T_FLAT + 6;
  const textBody: NeutralInstr[] = [
    { op: "local.get", index: T_S },
    { op: "value.to_object" },
    { op: "object.as", type: anyStrTypeIdx },
    { op: "call", funcIdx: flattenIdx },
    { op: "object.as", type: strTypeIdx },
    { op: "local.set", index: T_FLAT },
    // p = struct.new $JsonP(flat.data, flat.off, flat.off+flat.len)
    { op: "local.get", index: T_FLAT },
    { op: "record.get", type: strTypeIdx, field: 2 }, // data
    { op: "local.get", index: T_FLAT },
    { op: "record.get", type: strTypeIdx, field: 1 }, // off
    { op: "local.get", index: T_FLAT },
    { op: "record.get", type: strTypeIdx, field: 1 }, // off
    { op: "local.get", index: T_FLAT },
    { op: "record.get", type: strTypeIdx, field: 0 }, // len
    { op: "i32.add" },
    { op: "local.get", index: T_FLAT },
    { op: "record.get", type: strTypeIdx, field: 1 }, // off
    { op: "local.get", index: 1 },
    { op: "record.new", type: jsonPTypeIdx },
    { op: "local.set", index: T_P },
    // result = __json_parse_value(p)  — pass as anyref
    { op: "local.get", index: T_P },
    { op: "call", funcIdx: valueFuncIdx },
    { op: "local.set", index: T_RESULT },
    // trailing ws + EOF
    { op: "local.get", index: T_P },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.data },
    { op: "local.set", index: T_DATA },
    { op: "local.get", index: T_P },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.position },
    { op: "local.set", index: T_POS },
    { op: "local.get", index: T_P },
    { op: "record.get", type: jsonPTypeIdx, field: JSON_CURSOR_FIELD.end },
    { op: "local.set", index: T_END },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: T_POS },
            { op: "local.get", index: T_END },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: T_DATA },
            { op: "local.get", index: T_POS },
            { op: "sequence.get_unsigned", type: strDataTypeIdx },
            { op: "local.set", index: T_C },
            { op: "local.get", index: T_C },
            { op: "i32.const", value: 32 },
            { op: "i32.eq" },
            { op: "local.get", index: T_C },
            { op: "i32.const", value: 9 },
            { op: "i32.eq" },
            { op: "i32.or" },
            { op: "local.get", index: T_C },
            { op: "i32.const", value: 10 },
            { op: "i32.eq" },
            { op: "i32.or" },
            { op: "local.get", index: T_C },
            { op: "i32.const", value: 13 },
            { op: "i32.eq" },
            { op: "i32.or" },
            { op: "i32.eqz" },
            { op: "br_if", depth: 1 },
            ...increment(T_POS),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "local.get", index: T_POS },
    { op: "local.get", index: T_END },
    { op: "i32.lt_s" },
    ifEmpty([{ op: "local.get", index: T_P }, ...b.refuse]),
    { op: "local.get", index: T_RESULT },
  ];
  return textBody;
}
const locals = (body: string, types: ValType[]): LocalDef[] =>
  types.map((type, index) => ({ name: `${body}${index}`, type }));

export function buildJsonParseBodies(b: JsonParseBindings): {
  value: Definition;
  string: Definition;
  text: Definition;
} {
  const strRefNative: ValType = { kind: "ref", typeIdx: b.strTypeIdx };
  const strDataRef: ValType = { kind: "ref", typeIdx: b.strDataTypeIdx };
  const cursor: ValType = { kind: "ref", typeIdx: b.jsonPTypeIdx };
  return {
    value: {
      body: parseValue(b, valueCursor(b)),
      locals: locals("value", [
        cursor, // V_PS
        strDataRef, // V_DATA
        i32, // V_POS
        i32, // V_END
        i32, // V_C
        externref, // V_OBJ
        strRefNative, // V_KEY
        anyref, // V_VAL
        f64, // V_NUM
        { kind: "i64" }, // V_MANT
        f64, // V_SIGN
        i32, // V_EXP
        i32, // V_EXPSIGN
        i32, // V_EXPMAG
        i32, // V_INDEX
        i32, // V_START
      ]),
    },
    string: {
      body: jsonStringBody(b),
      locals: locals("string", [
        cursor, // S_PS
        strDataRef, // S_DATA
        i32, // S_POS
        i32, // S_END
        i32, // S_START
        i32, // S_RAWEND
        strDataRef, // S_OUT
        i32, // S_N
        i32, // S_C
        i32, // S_HEX
        i32, // S_K
        i32, // S_SCAN
      ]),
    },
    text: {
      body: parseText(b),
      locals: locals("text", [
        strRefNative, // T_FLAT
        cursor, // T_P
        anyref, // T_RESULT
        i32, // T_POS
        i32, // T_END
        strDataRef, // T_DATA
        i32, // T_C
      ]),
    },
  };
}
