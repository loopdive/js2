// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Pure Wasm JSON grammar. The caller supplies the active realm's constructors,
 * own-data-property writer, array append operation, and SyntaxError throw. */
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";

/** Only instruction operands mention this private cursor. The recursive functions share it through anyref. */
export function createJsonParseCursorType(strDataTypeIdx: number): StructTypeDef {
  return {
    kind: "struct",
    name: "$JsonP",
    fields: [
      { name: "$data", type: { kind: "ref", typeIdx: strDataTypeIdx }, mutable: false },
      { name: "$pos", type: { kind: "i32" }, mutable: true },
      { name: "$end", type: { kind: "i32" }, mutable: false },
    ],
  };
}
export interface JsonParseBindings {
  readonly jsonPTypeIdx: number;
  readonly strDataTypeIdx: number;
  readonly strTypeIdx: number;
  readonly anyStrTypeIdx: number;
  readonly boxBoolTypeIdx: number;
  readonly boxNumTypeIdx: number;
  readonly createObject: number;
  readonly defineOwnProperty: number;
  readonly createArray: number;
  readonly appendElement: number;
  /** A callback taking the new own index after (array, value). */
  readonly indexedAppend?: boolean;
  /** Converts a validated numeric token with the active realm’s StringToNumber scanner. */
  readonly numberFromText?: number;
  readonly flattenIdx: number;
  readonly valueFuncIdx: number;
  readonly strParseFuncIdx: number;
  readonly throwSyntaxError: (message: string) => Instr[];
}
interface Definition {
  locals: { count: number; type: ValType }[];
  body: Instr[];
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
const V_MANT = 10; // f64
const V_SIGN = 11; // f64
const V_EXP = 12; // i32
const V_EXPSIGN = 13; // i32
const V_EXPMAG = 14; // i32
const EQ_HEAP_TYPE = -19;
const V_INDEX = 15,
  V_START = 16;
const S_P = 0; // anyref
const S_PS = 1; // ref $JsonP
const S_DATA = 2; // ref $strData (input)
const S_POS = 3; // i32
const S_END = 4; // i32
const S_START = 5; // i32 span start (after '"')
const S_RAWEND = 6; // i32 closing '"' index
const S_OUT = 7; // ref $strData (output buffer)
const S_N = 8; // i32 output count
const S_C = 9; // i32
const S_HEX = 10; // i32 \uXXXX
const S_K = 11; // i32 hex loop counter
const S_SCAN = 12; // i32 first-pass scan cursor
const T_S = 0;
const T_FLAT = 1; // ref $NativeString
const T_P = 2; // ref $JsonP
const T_RESULT = 3; // anyref
const T_POS = 4; // i32
const T_END = 5; // i32
const T_DATA = 6; // ref $strData
const T_C = 7; // i32

function valueCursor(b: JsonParseBindings) {
  const { jsonPTypeIdx, strDataTypeIdx, boxBoolTypeIdx, boxNumTypeIdx, throwSyntaxError } = b;
  // p (anyref) → ref $JsonP in V_PS, done once at entry.
  const castP: Instr[] = [
    { op: "local.get", index: V_P },
    { op: "ref.cast", typeIdx: jsonPTypeIdx },
    { op: "local.set", index: V_PS },
  ];
  const loadPos: Instr[] = [
    { op: "local.get", index: V_PS },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: V_POS },
  ];
  const storePos: Instr[] = [
    { op: "local.get", index: V_PS },
    { op: "local.get", index: V_POS },
    { op: "struct.set", typeIdx: jsonPTypeIdx, fieldIdx: 1 },
  ];
  const loadC: Instr[] = [
    { op: "local.get", index: V_DATA },
    { op: "local.get", index: V_POS },
    { op: "array.get_u", typeIdx: strDataTypeIdx },
    { op: "local.set", index: V_C },
  ];
  const cEqV = (code: number): Instr[] => [
    { op: "local.get", index: V_C },
    { op: "i32.const", value: code },
    { op: "i32.eq" },
  ];

  const skipWsV: Instr[] = [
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
            { op: "local.get", index: V_POS },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: V_POS },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];

  // Expect data[pos]==code then advance; mismatch/EOF → SyntaxError(msg).
  const expectChar = (code: number, msg: string): Instr[] => [
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(msg) },
    ...loadC,
    ...cEqV(code),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError(msg) },
    { op: "local.get", index: V_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: V_POS },
  ];

  // Match a literal keyword (true/false/null) at pos; advance, else SyntaxError.
  const matchKeyword = (word: string): Instr[] => {
    const out: Instr[] = [];
    for (let k = 0; k < word.length; k++) {
      out.push(
        { op: "local.get", index: V_POS },
        { op: "local.get", index: V_END },
        { op: "i32.ge_s" },
        { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
        { op: "local.get", index: V_DATA },
        { op: "local.get", index: V_POS },
        { op: "array.get_u", typeIdx: strDataTypeIdx },
        { op: "i32.const", value: word.charCodeAt(k) },
        { op: "i32.ne" },
        { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected token in JSON") },
        { op: "local.get", index: V_POS },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: V_POS },
      );
    }
    return out;
  };

  // Primitive box helpers (leave an `anyref` on the stack). Numbers/booleans use
  // the standalone boxed structs so object/array member reads unbox them; JSON
  // `null` becomes a null eqref (reads back as `null`, distinct from a missing
  // property which reads `undefined`).
  const boxNullAny: Instr[] = [{ op: "ref.null", typeIdx: EQ_HEAP_TYPE }];
  // JSON booleans box as a `$__box_number_struct` holding 1.0/0.0 — the SAME
  // representation `o.t = true` produces in a standalone object (TS `true` is an
  // i32 and the i32→externref store path boxes it as a number, #2166 PR-A note).
  // Matching it keeps member reads/round-trips consistent (`o.t ? …` works); a
  // distinct boolean identity (`o.t === true`) is the broader standalone
  // boolean-boxing gap (overlaps #1917), out of PR-C scope.
  // (#6775 S4) …unless the module HAS the `$__box_boolean_struct`: then a JSON
  // boolean is a real boolean (`JSON.parse('false') === false`, `typeof` is
  // "boolean") — the number box answered `typeof` "number".
  const boxBoolAny = (v: number): Instr[] =>
    boxBoolTypeIdx >= 0
      ? [
          { op: "i32.const", value: v },
          { op: "struct.new", typeIdx: boxBoolTypeIdx },
        ]
      : [
          { op: "f64.const", value: v },
          { op: "struct.new", typeIdx: boxNumTypeIdx },
        ];
  const boxF64AnyFromLocal = (local: number): Instr[] => [
    { op: "local.get", index: local },
    { op: "struct.new", typeIdx: boxNumTypeIdx },
  ];

  // (#2721) JSON number-grammar guards (§25.5.1 / JSON.org `number`). Host
  // `JSON.parse` rejects a leading zero followed by another digit ("01") and a
  // decimal point with no following digit ("1."); the hand-written parser below
  // was too permissive and silently accepted both. These reusable Instr[]
  // blocks throw a standalone `SyntaxError` (via `throwSyntaxError`) to match.
  //
  // integerStartGuard: cursor is at the first integer digit (after the optional
  // '-'). The JSON grammar requires `int = "0" / (digit1-9 *DIGIT)`, so:
  //   (1) EOF here is invalid (a lone "-") → SyntaxError. This ALSO keeps the
  //       guard bounds-safe — `loadC` below reads `data[V_POS]`, which would
  //       trap out-of-bounds for a lone "-" where V_POS has reached V_END.
  //   (2) a non-digit here is invalid → SyntaxError.
  //   (3) a leading '0' (48) followed by another digit ("01") is invalid.
  // Leaves V_C clobbered (the integer loop re-loads it); touches no other state.
  const integerStartGuard: Instr[] = [
    // (1) EOF → SyntaxError (also makes the loadC below in-bounds).
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
    // (2) first integer char must be a digit.
    ...loadC, // V_C = data[V_POS]
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 48 },
    { op: "i32.lt_s" },
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 57 },
    { op: "i32.gt_s" },
    { op: "i32.or" }, // not a digit
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected token in JSON") },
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
        { op: "array.get_u", typeIdx: strDataTypeIdx },
        { op: "local.set", index: V_C }, // V_C = data[V_POS+1]
        { op: "local.get", index: V_C },
        { op: "i32.const", value: 48 },
        { op: "i32.ge_s" },
        { op: "local.get", index: V_C },
        { op: "i32.const", value: 57 },
        { op: "i32.le_s" },
        { op: "i32.and" }, // next char is a digit
        { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected number in JSON") },
      ],
    },
  ];

  // digitRequiredGuard: at least one DIGIT is required at the cursor, else
  // SyntaxError. Used after the '.' (`frac = "." 1*DIGIT` — rejects "1.",
  // "1.e5") and after the exponent 'e'/'E' + optional sign (`exp = e [sign]
  // 1*DIGIT` — rejects "1e", "1e+"). EOF here is also invalid. Leaves V_C
  // clobbered (the following digit loop re-loads it).
  const digitRequiredGuard: Instr[] = [
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
    ...loadC, // V_C = data[V_POS]
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 48 },
    { op: "i32.lt_s" },
    { op: "local.get", index: V_C },
    { op: "i32.const", value: 57 },
    { op: "i32.gt_s" },
    { op: "i32.or" }, // not a digit
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected token in JSON") },
  ];

  // number parser (cursor at '-'/digit) → f64 in V_NUM; advances V_POS.
  return {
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

function numberExponent(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): Instr[] {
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
            { op: "local.get", index: V_POS },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: V_POS },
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
                  then: [
                    { op: "i32.const", value: -1 },
                    { op: "local.set", index: V_EXPSIGN },
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
                  ],
                  else: [
                    ...cEqV(43),
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [
                        { op: "local.get", index: V_POS },
                        { op: "i32.const", value: 1 },
                        { op: "i32.add" },
                        { op: "local.set", index: V_POS },
                      ],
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
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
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

function scaleLegacyNumber(): Instr[] {
  return [
    // result = sign*mant*10^exp → V_NUM (reuse V_NUM as running pow)
    { op: "f64.const", value: 1 },
    { op: "local.set", index: V_NUM },
    { op: "local.get", index: V_EXP },
    { op: "i32.const", value: 0 },
    { op: "i32.ge_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                { op: "local.get", index: V_EXP },
                { op: "i32.eqz" },
                { op: "br_if", depth: 1 },
                { op: "local.get", index: V_NUM },
                { op: "f64.const", value: 10 },
                { op: "f64.mul" },
                { op: "local.set", index: V_NUM },
                { op: "local.get", index: V_EXP },
                { op: "i32.const", value: 1 },
                { op: "i32.sub" },
                { op: "local.set", index: V_EXP },
                { op: "br", depth: 0 },
              ],
            },
          ],
        },
      ],
      else: [
        {
          op: "block",
          blockType: { kind: "empty" },
          body: [
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                { op: "local.get", index: V_EXP },
                { op: "i32.eqz" },
                { op: "br_if", depth: 1 },
                { op: "local.get", index: V_NUM },
                { op: "f64.const", value: 10 },
                { op: "f64.div" },
                { op: "local.set", index: V_NUM },
                { op: "local.get", index: V_EXP },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: V_EXP },
                { op: "br", depth: 0 },
              ],
            },
          ],
        },
      ],
    },
    { op: "local.get", index: V_SIGN },
    { op: "local.get", index: V_MANT },
    { op: "f64.mul" },
    { op: "local.get", index: V_NUM },
    { op: "f64.mul" },
    { op: "local.set", index: V_NUM },
  ];
}

function parseNumber(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): Instr[] {
  const { strTypeIdx } = b;
  const { loadC, cEqV, integerStartGuard, digitRequiredGuard } = cursor;
  return [
    ...(b.numberFromText === undefined
      ? []
      : [
          { op: "local.get" as const, index: V_POS },
          { op: "local.set" as const, index: V_START },
        ]),
    { op: "f64.const", value: 1 },
    { op: "local.set", index: V_SIGN },
    { op: "f64.const", value: 0 },
    { op: "local.set", index: V_MANT },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: V_EXP },
    ...loadC,
    ...cEqV(45),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "f64.const", value: -1 },
        { op: "local.set", index: V_SIGN },
        { op: "local.get", index: V_POS },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: V_POS },
      ],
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
            { op: "local.get", index: V_MANT },
            { op: "f64.const", value: 10 },
            { op: "f64.mul" },
            { op: "local.get", index: V_C },
            { op: "i32.const", value: 48 },
            { op: "i32.sub" },
            { op: "f64.convert_i32_s" },
            { op: "f64.add" },
            { op: "local.set", index: V_MANT },
            { op: "local.get", index: V_POS },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: V_POS },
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
            { op: "local.get", index: V_POS },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: V_POS },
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
                    { op: "local.get", index: V_MANT },
                    { op: "f64.const", value: 10 },
                    { op: "f64.mul" },
                    { op: "local.get", index: V_C },
                    { op: "i32.const", value: 48 },
                    { op: "i32.sub" },
                    { op: "f64.convert_i32_s" },
                    { op: "f64.add" },
                    { op: "local.set", index: V_MANT },
                    { op: "local.get", index: V_EXP },
                    { op: "i32.const", value: 1 },
                    { op: "i32.sub" },
                    { op: "local.set", index: V_EXP },
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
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
    ...(b.numberFromText === undefined
      ? scaleLegacyNumber()
      : [
          { op: "local.get" as const, index: V_POS },
          { op: "local.get" as const, index: V_START },
          { op: "i32.sub" as const },
          { op: "local.get" as const, index: V_START },
          { op: "local.get" as const, index: V_DATA },
          { op: "struct.new" as const, typeIdx: strTypeIdx },
          { op: "extern.convert_any" as const },
          { op: "call" as const, funcIdx: b.numberFromText },
          { op: "local.set" as const, index: V_NUM },
        ]),
  ];
}

function parseObject(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): Instr[] {
  const { createObject, defineOwnProperty, valueFuncIdx, strParseFuncIdx, throwSyntaxError } = b;
  const { loadPos, storePos, loadC, cEqV, skipWsV, expectChar } = cursor;
  return [
    { op: "local.get", index: V_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: V_POS },
    ...storePos,
    { op: "call", funcIdx: createObject },
    { op: "local.set", index: V_OBJ },
    ...skipWsV,
    ...storePos,
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
    ...loadC,
    ...cEqV(125), // '}'
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: V_POS },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: V_POS },
        ...storePos,
      ],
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
                { op: "call", funcIdx: strParseFuncIdx },
                { op: "local.set", index: V_KEY },
                ...loadPos,
                ...skipWsV,
                ...storePos,
                ...expectChar(58, "Expected ':' after property name in JSON"),
                ...storePos,
                // val = __json_parse_value(p)
                { op: "local.get", index: V_P },
                { op: "call", funcIdx: valueFuncIdx },
                { op: "local.set", index: V_VAL },
                ...loadPos,
                // __extern_set(obj, key(externref), val(externref))
                { op: "local.get", index: V_OBJ },
                { op: "local.get", index: V_KEY },
                { op: "extern.convert_any" },
                { op: "local.get", index: V_VAL },
                { op: "extern.convert_any" },
                { op: "call", funcIdx: defineOwnProperty },
                ...skipWsV,
                ...storePos,
                { op: "local.get", index: V_POS },
                { op: "local.get", index: V_END },
                { op: "i32.ge_s" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: throwSyntaxError("Unexpected end of JSON input"),
                },
                ...loadC,
                ...cEqV(44), // ','
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
                    ...storePos,
                    { op: "br", depth: 1 }, // continue member loop
                  ],
                },
                ...cEqV(125), // '}'
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
                    ...storePos,
                    { op: "br", depth: 2 }, // break member loop
                  ],
                },
                ...throwSyntaxError("Expected ',' or '}' after property value in JSON"),
              ],
            },
          ],
        },
      ],
    },
    { op: "local.get", index: V_OBJ },
    { op: "any.convert_extern" },
  ];
}

function parseArray(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): Instr[] {
  const { createArray, appendElement, valueFuncIdx, throwSyntaxError } = b;
  const { loadPos, storePos, loadC, cEqV, skipWsV } = cursor;
  return [
    { op: "local.get", index: V_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: V_POS },
    ...storePos,
    { op: "call", funcIdx: createArray },
    { op: "local.set", index: V_OBJ },
    ...skipWsV,
    ...storePos,
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: throwSyntaxError("Unexpected end of JSON input"),
    },
    ...loadC,
    ...cEqV(93), // ']'
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: V_POS },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
        { op: "local.set", index: V_POS },
        ...storePos,
      ],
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
                { op: "extern.convert_any" },
                ...(b.indexedAppend ? [{ op: "local.get" as const, index: V_INDEX }] : []),
                { op: "call", funcIdx: appendElement },
                ...(b.indexedAppend
                  ? [
                      { op: "local.get" as const, index: V_INDEX },
                      { op: "i32.const" as const, value: 1 },
                      { op: "i32.add" as const },
                      { op: "local.set" as const, index: V_INDEX },
                    ]
                  : []),
                ...skipWsV,
                ...storePos,
                { op: "local.get", index: V_POS },
                { op: "local.get", index: V_END },
                { op: "i32.ge_s" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: throwSyntaxError("Unexpected end of JSON input"),
                },
                ...loadC,
                ...cEqV(44), // ','
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
                    ...storePos,
                    { op: "br", depth: 1 }, // continue element loop
                  ],
                },
                ...cEqV(93), // ']'
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    { op: "local.get", index: V_POS },
                    { op: "i32.const", value: 1 },
                    { op: "i32.add" },
                    { op: "local.set", index: V_POS },
                    ...storePos,
                    { op: "br", depth: 2 }, // break element loop
                  ],
                },
                ...throwSyntaxError("Expected ',' or ']' after array element in JSON"),
              ],
            },
          ],
        },
      ],
    },
    { op: "local.get", index: V_OBJ },
    { op: "any.convert_extern" },
  ];
}

function parseValue(b: JsonParseBindings, cursor: ReturnType<typeof valueCursor>): Instr[] {
  const { jsonPTypeIdx, strParseFuncIdx, throwSyntaxError } = b;
  const { castP, loadPos, storePos, loadC, cEqV, skipWsV, matchKeyword, boxNullAny, boxBoolAny, boxF64AnyFromLocal } =
    cursor;
  const parseNumberV = parseNumber(b, cursor);
  const valueBody: Instr[] = [
    ...castP,
    { op: "local.get", index: V_PS },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: V_DATA },
    ...loadPos,
    { op: "local.get", index: V_PS },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 2 },
    { op: "local.set", index: V_END },
    ...skipWsV,
    { op: "local.get", index: V_POS },
    { op: "local.get", index: V_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
    ...loadC,
    ...storePos,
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
                              else: throwSyntaxError("Unexpected token in JSON"),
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

  return valueBody;
}

function stringCursor(b: JsonParseBindings) {
  const { strDataTypeIdx, throwSyntaxError } = b;
  const sLoadC: Instr[] = [
    { op: "local.get", index: S_DATA },
    { op: "local.get", index: S_POS },
    { op: "array.get_u", typeIdx: strDataTypeIdx },
    { op: "local.set", index: S_C },
  ];
  const sAdvance: Instr[] = [
    { op: "local.get", index: S_POS },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: S_POS },
  ];
  const sEmit = (valueInstrs: Instr[]): Instr[] => [
    { op: "local.get", index: S_OUT },
    { op: "local.get", index: S_N },
    ...valueInstrs,
    { op: "array.set", typeIdx: strDataTypeIdx },
    { op: "local.get", index: S_N },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: S_N },
  ];
  const sHexDigit: Instr[] = [
    { op: "local.get", index: S_POS },
    { op: "local.get", index: S_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
    ...sLoadC,
    // §25.5.1 HexDigit strictness: c must be 0-9 (48-57), A-F (65-70) or a-f
    // (97-102). A non-hex byte (e.g. the `"` in a short `\u005"` escape, or the
    // `X` in `\u0X50`) is a SyntaxError — the old code silently treated ANY
    // byte as a digit, accepting invalid escapes (15.12.1.1-g5-2 / g5-3).
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 48 },
    { op: "i32.ge_s" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 57 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 65 },
    { op: "i32.ge_s" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 70 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 97 },
    { op: "i32.ge_s" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 102 },
    { op: "i32.le_s" },
    { op: "i32.and" },
    { op: "i32.or" },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Bad Unicode escape in JSON") },
    { op: "local.get", index: S_HEX },
    { op: "i32.const", value: 4 },
    { op: "i32.shl" },
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 58 },
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "val", type: i32 },
      then: [{ op: "local.get", index: S_C }, { op: "i32.const", value: 48 }, { op: "i32.sub" }],
      else: [
        { op: "local.get", index: S_C },
        { op: "i32.const", value: 97 },
        { op: "i32.ge_s" },
        {
          op: "if",
          blockType: { kind: "val", type: i32 },
          then: [{ op: "local.get", index: S_C }, { op: "i32.const", value: 87 }, { op: "i32.sub" }],
          else: [{ op: "local.get", index: S_C }, { op: "i32.const", value: 55 }, { op: "i32.sub" }],
        },
      ],
    },
    { op: "i32.add" },
    { op: "local.set", index: S_HEX },
    ...sAdvance,
  ];

  return { sLoadC, sAdvance, sEmit, sHexDigit };
}

function parseString(b: JsonParseBindings, strings: ReturnType<typeof stringCursor>): Instr[] {
  const { jsonPTypeIdx, strDataTypeIdx, strTypeIdx, throwSyntaxError } = b;
  const { sLoadC, sAdvance, sEmit, sHexDigit } = strings;
  const strParseBody: Instr[] = [
    { op: "local.get", index: S_P },
    { op: "ref.cast", typeIdx: jsonPTypeIdx },
    { op: "local.set", index: S_PS },
    { op: "local.get", index: S_PS },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: S_DATA },
    { op: "local.get", index: S_PS },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: S_POS },
    { op: "local.get", index: S_PS },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 2 },
    { op: "local.set", index: S_END },
    // opening '"'
    { op: "local.get", index: S_POS },
    { op: "local.get", index: S_END },
    { op: "i32.ge_s" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected end of JSON input") },
    ...sLoadC,
    { op: "local.get", index: S_C },
    { op: "i32.const", value: 34 },
    { op: "i32.ne" },
    { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unexpected token in JSON") },
    ...sAdvance,
    { op: "local.get", index: S_POS },
    { op: "local.set", index: S_START },
    // first pass: scan to closing quote
    { op: "local.get", index: S_POS },
    { op: "local.set", index: S_SCAN },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: S_SCAN },
            { op: "local.get", index: S_END },
            { op: "i32.ge_s" },
            { op: "if", blockType: { kind: "empty" }, then: throwSyntaxError("Unterminated string in JSON") },
            { op: "local.get", index: S_DATA },
            { op: "local.get", index: S_SCAN },
            { op: "array.get_u", typeIdx: strDataTypeIdx },
            { op: "local.set", index: S_C },
            { op: "local.get", index: S_C },
            { op: "i32.const", value: 34 },
            { op: "i32.eq" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: S_C },
            { op: "i32.const", value: 92 },
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: S_SCAN },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "local.set", index: S_SCAN },
              ],
            },
            { op: "local.get", index: S_SCAN },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: S_SCAN },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "local.get", index: S_SCAN },
    { op: "local.set", index: S_RAWEND },
    // buffer capacity = rawEnd - start
    { op: "local.get", index: S_RAWEND },
    { op: "local.get", index: S_START },
    { op: "i32.sub" },
    { op: "array.new_default", typeIdx: strDataTypeIdx },
    { op: "local.set", index: S_OUT },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: S_N },
    // second pass: copy/unescape until rawEnd
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: S_POS },
            { op: "local.get", index: S_RAWEND },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            ...sLoadC,
            { op: "local.get", index: S_C },
            { op: "i32.const", value: 92 }, // '\'
            { op: "i32.eq" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...sAdvance,
                { op: "local.get", index: S_POS },
                { op: "local.get", index: S_RAWEND },
                { op: "i32.ge_s" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: throwSyntaxError("Unterminated string in JSON"),
                },
                ...sLoadC,
                { op: "local.get", index: S_C },
                { op: "i32.const", value: 117 }, // 'u'
                { op: "i32.eq" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...sAdvance,
                    { op: "i32.const", value: 0 },
                    { op: "local.set", index: S_HEX },
                    { op: "i32.const", value: 0 },
                    { op: "local.set", index: S_K },
                    {
                      op: "block",
                      blockType: { kind: "empty" },
                      body: [
                        {
                          op: "loop",
                          blockType: { kind: "empty" },
                          body: [
                            { op: "local.get", index: S_K },
                            { op: "i32.const", value: 4 },
                            { op: "i32.ge_s" },
                            { op: "br_if", depth: 1 },
                            ...sHexDigit,
                            { op: "local.get", index: S_K },
                            { op: "i32.const", value: 1 },
                            { op: "i32.add" },
                            { op: "local.set", index: S_K },
                            { op: "br", depth: 0 },
                          ],
                        },
                      ],
                    },
                    ...sEmit([{ op: "local.get", index: S_HEX }]),
                  ],
                  else: [
                    ...sEmit([
                      { op: "local.get", index: S_C },
                      { op: "i32.const", value: 98 }, // 'b'
                      { op: "i32.eq" },
                      {
                        op: "if",
                        blockType: { kind: "val", type: i32 },
                        then: [{ op: "i32.const", value: 8 }],
                        else: [
                          { op: "local.get", index: S_C },
                          { op: "i32.const", value: 102 }, // 'f'
                          { op: "i32.eq" },
                          {
                            op: "if",
                            blockType: { kind: "val", type: i32 },
                            then: [{ op: "i32.const", value: 12 }],
                            else: [
                              { op: "local.get", index: S_C },
                              { op: "i32.const", value: 110 }, // 'n'
                              { op: "i32.eq" },
                              {
                                op: "if",
                                blockType: { kind: "val", type: i32 },
                                then: [{ op: "i32.const", value: 10 }],
                                else: [
                                  { op: "local.get", index: S_C },
                                  { op: "i32.const", value: 114 }, // 'r'
                                  { op: "i32.eq" },
                                  {
                                    op: "if",
                                    blockType: { kind: "val", type: i32 },
                                    then: [{ op: "i32.const", value: 13 }],
                                    else: [
                                      { op: "local.get", index: S_C },
                                      { op: "i32.const", value: 116 }, // 't'
                                      { op: "i32.eq" },
                                      {
                                        op: "if",
                                        blockType: { kind: "val", type: i32 },
                                        then: [{ op: "i32.const", value: 9 }],
                                        else: [{ op: "local.get", index: S_C }],
                                      },
                                    ],
                                  },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ]),
                    ...sAdvance,
                  ],
                },
              ],
              else: [
                // §25.5.1 JSONString grammar: unescaped code units U+0000..U+001F
                // are NOT permitted in a JSON string — they must be escaped. An
                // unescaped control byte is a SyntaxError (15.12.1.1-g4-*). The
                // old copy loop passed them through verbatim.
                { op: "local.get", index: S_C },
                { op: "i32.const", value: 0x20 },
                { op: "i32.lt_u" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: throwSyntaxError("Bad control character in string literal in JSON"),
                },
                ...sEmit([{ op: "local.get", index: S_C }]),
                ...sAdvance,
              ],
            },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // advance past closing quote, write cursor back into p.pos
    { op: "local.get", index: S_RAWEND },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    { op: "local.set", index: S_POS },
    { op: "local.get", index: S_PS },
    { op: "local.get", index: S_POS },
    { op: "struct.set", typeIdx: jsonPTypeIdx, fieldIdx: 1 },
    // struct.new $NativeString(len=S_N, off=0, data=S_OUT)
    { op: "local.get", index: S_N },
    { op: "i32.const", value: 0 },
    { op: "local.get", index: S_OUT },
    { op: "struct.new", typeIdx: strTypeIdx },
  ];
  return strParseBody;
}

function parseText(b: JsonParseBindings): Instr[] {
  const { jsonPTypeIdx, strDataTypeIdx, strTypeIdx, anyStrTypeIdx, flattenIdx, valueFuncIdx, throwSyntaxError } = b;
  const textBody: Instr[] = [
    { op: "local.get", index: T_S },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: anyStrTypeIdx },
    { op: "call", funcIdx: flattenIdx },
    { op: "ref.cast", typeIdx: strTypeIdx },
    { op: "local.set", index: T_FLAT },
    // p = struct.new $JsonP(flat.data, flat.off, flat.off+flat.len)
    { op: "local.get", index: T_FLAT },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 2 }, // data
    { op: "local.get", index: T_FLAT },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 }, // off
    { op: "local.get", index: T_FLAT },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 1 }, // off
    { op: "local.get", index: T_FLAT },
    { op: "struct.get", typeIdx: strTypeIdx, fieldIdx: 0 }, // len
    { op: "i32.add" },
    { op: "struct.new", typeIdx: jsonPTypeIdx },
    { op: "local.set", index: T_P },
    // result = __json_parse_value(p)  — pass as anyref
    { op: "local.get", index: T_P },
    { op: "call", funcIdx: valueFuncIdx },
    { op: "local.set", index: T_RESULT },
    // trailing ws + EOF
    { op: "local.get", index: T_P },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 0 },
    { op: "local.set", index: T_DATA },
    { op: "local.get", index: T_P },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 1 },
    { op: "local.set", index: T_POS },
    { op: "local.get", index: T_P },
    { op: "struct.get", typeIdx: jsonPTypeIdx, fieldIdx: 2 },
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
            { op: "array.get_u", typeIdx: strDataTypeIdx },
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
            { op: "local.get", index: T_POS },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: T_POS },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "local.get", index: T_POS },
    { op: "local.get", index: T_END },
    { op: "i32.lt_s" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: throwSyntaxError("Unexpected non-whitespace character after JSON"),
    },
    { op: "local.get", index: T_RESULT },
  ];
  return textBody;
}
export function buildJsonParseBodies(b: JsonParseBindings): {
  value: Definition;
  string: Definition;
  text: Definition;
} {
  const strRefNative: ValType = { kind: "ref", typeIdx: b.strTypeIdx };
  const strDataRef: ValType = { kind: "ref", typeIdx: b.strDataTypeIdx };
  const { jsonPTypeIdx } = b;
  return {
    value: {
      body: parseValue(b, valueCursor(b)),
      locals: [
        { count: 1, type: { kind: "ref", typeIdx: jsonPTypeIdx } }, // V_PS
        { count: 1, type: strDataRef }, // V_DATA
        { count: 1, type: i32 }, // V_POS
        { count: 1, type: i32 }, // V_END
        { count: 1, type: i32 }, // V_C
        { count: 1, type: externref }, // V_OBJ
        { count: 1, type: strRefNative }, // V_KEY
        { count: 1, type: anyref }, // V_VAL
        { count: 1, type: f64 }, // V_NUM
        { count: 1, type: f64 }, // V_MANT
        { count: 1, type: f64 }, // V_SIGN
        { count: 1, type: i32 }, // V_EXP
        { count: 1, type: i32 }, // V_EXPSIGN
        { count: 1, type: i32 }, // V_EXPMAG
        ...(b.indexedAppend || b.numberFromText !== undefined
          ? [
              { count: 1, type: i32 },
              { count: 1, type: i32 },
            ]
          : []),
      ],
    },
    string: {
      body: parseString(b, stringCursor(b)),
      locals: [
        { count: 1, type: { kind: "ref", typeIdx: jsonPTypeIdx } }, // S_PS
        { count: 1, type: strDataRef }, // S_DATA
        { count: 1, type: i32 }, // S_POS
        { count: 1, type: i32 }, // S_END
        { count: 1, type: i32 }, // S_START
        { count: 1, type: i32 }, // S_RAWEND
        { count: 1, type: strDataRef }, // S_OUT
        { count: 1, type: i32 }, // S_N
        { count: 1, type: i32 }, // S_C
        { count: 1, type: i32 }, // S_HEX
        { count: 1, type: i32 }, // S_K
        { count: 1, type: i32 }, // S_SCAN
      ],
    },
    text: {
      body: parseText(b),
      locals: [
        { count: 1, type: strRefNative }, // T_FLAT
        { count: 1, type: { kind: "ref", typeIdx: jsonPTypeIdx } }, // T_P
        { count: 1, type: anyref }, // T_RESULT
        { count: 1, type: i32 }, // T_POS
        { count: 1, type: i32 }, // T_END
        { count: 1, type: strDataRef }, // T_DATA
        { count: 1, type: i32 }, // T_C
      ],
    },
  };
}
