// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7978) `js.object.typed-array-key(object, key) -> index`: the integer-indexed exotic object's test of a property key
 * (§10.4.5, CanonicalNumericIndexString §7.1.21). Where `object` is a realm TypedArray and `key` a String for which
 * ToString(ToNumber(key)) is `key` (or `key` is "-0"), the key names an element: an array index is answered as the
 * index; any other canonical numeric key names no valid element (no TypedArray of the realm reaches 2^32 - 1
 * elements, and the rest are negative, fractional, -0, NaN or infinite), -1. Every other object or key is ordinary,
 * -2.
 *
 * The test is a scan of the key against the shapes Number::toString writes
 * (§6.1.6.1.20): an optional `-`, then `Infinity`, `NaN`, or the decimal digits without a redundant zero, in the
 * exponent form exactly where the magnitude needs it (at least 1e21 or below 1e-6). With at most 15 significant
 * digits a key of that shape is the shortest round trip of its value, and with more than 17 it is none. Between them
 * the key is compared with ToString(ToNumber(key)), or in a program without Number::toString it is the named abort.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { REALM_BRAND } from "../../contracts/native-realm-catalog.js";
import {
  f64Const as f64,
  i32Const as i32,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { isBranded, type RealmBufferOperands } from "./realm-buffer-bodies.js";

export interface TypedArrayKeyOperands extends RealmBufferOperands {
  /** The kernel's array index of a key `(key) -> i64`, -1 for none. */
  readonly arrayIndex: FuncHandle;
  readonly strings: {
    readonly anyStrTypeIdx: number;
    readonly nativeStrTypeIdx: number;
    readonly nativeStrDataTypeIdx: number;
    readonly flatten: FuncHandle;
  };
  /** What decides a numeric key of more significant digits than the scan does. */
  readonly longKey: LongKeyTest;
}

/** ToNumber, ToString and the equality of strings; or, without a ToString in the program, the named abort. */
export type LongKeyTest =
  | { readonly toNumber: FuncHandle; readonly toString: FuncHandle; readonly equals: FuncHandle }
  | { readonly abort: FuncHandle };

/** The answers: an element past the TypedArray's, and an ordinary key. */
const PAST = -1;
const ORDINARY = -2;
/** Number::toString's exponent form starts at 1e21 and below 1e-6; past 1e300 the value may round to Infinity. */
const [DECIMAL_DIGITS, LEADING_ZEROS, EXPONENT_LIMIT, EXACT_DIGITS, MOST_DIGITS] = [21, 5, 300, 15, 17];
const [MINUS, DOT, ZERO, NINE, E, PLUS] = ["-", ".", "0", "9", "e", "+"].map((c) => c.charCodeAt(0)) as number[];

/** The scan's locals, after the parameters `(object, key)`. */
const L = {
  flat: 2,
  length: 3,
  offset: 4,
  at: 5,
  char: 6,
  /** Digits since the first non-zero one, and that count at the last non-zero one (the significant digits). */
  count: 7,
  significant: 8,
  /** The integer part's digits; a fraction's zeros before its first non-zero digit. */
  integerDigits: 9,
  leadingZeros: 10,
  zeroInteger: 11,
  exponent: 12,
  exponentNegative: 13,
} as const;

const answer = (value: number): NeutralInstr[] => [f64(value), { op: "return" }];
const ordinaryUnless = (test: NeutralInstr[]): NeutralInstr[] => [
  ...test,
  { op: "i32.eqz" },
  ifEmpty(answer(ORDINARY)),
];

/** The code unit `delta` past the scan position (the caller keeps it inside the key). */
const unitAt = (d: TypedArrayKeyOperands, delta: number): NeutralInstr[] => [
  get(L.flat),
  { op: "record.get", type: d.strings.nativeStrTypeIdx, field: 2 },
  get(L.offset),
  get(L.at),
  { op: "i32.add" },
  ...(delta === 0 ? [] : [i32(delta), { op: "i32.add" } as NeutralInstr]),
  { op: "sequence.get_unsigned", type: d.strings.nativeStrDataTypeIdx },
];
/** The code unit at the scan position into `char`, -1 at the end. */
const peek = (d: TypedArrayKeyOperands): NeutralInstr[] => [
  get(L.at),
  get(L.length),
  { op: "i32.lt_u" },
  { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then: unitAt(d, 0), else: [i32(-1)] },
  set(L.char),
];
const advance: NeutralInstr[] = [get(L.at), i32(1), { op: "i32.add" }, set(L.at)];
const is = (code: number): NeutralInstr[] => [get(L.char), i32(code), { op: "i32.eq" }];
const isDigit = (from = ZERO): NeutralInstr[] => [
  get(L.char),
  i32(from),
  { op: "i32.sub" },
  i32(NINE - from),
  { op: "i32.le_u" },
];

/** Whether (an i32) the rest of the key from the scan position is `word`. */
function restIs(d: TypedArrayKeyOperands, word: string): NeutralInstr[] {
  const unit = (index: number): NeutralInstr[] => [...unitAt(d, index), i32(word.charCodeAt(index)), { op: "i32.eq" }];
  return [
    get(L.length),
    get(L.at),
    { op: "i32.sub" },
    i32(word.length),
    { op: "i32.eq" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        ...unit(0),
        ...[...word].slice(1).flatMap((_, index) => [...unit(index + 1), { op: "i32.and" } as NeutralInstr]),
      ],
      else: [i32(0)],
    },
  ];
}

/**
 * The run of decimal digits at the scan position, counting the significant ones (and, where `zeros` is given, the
 * zeros before the first non-zero digit into it) and every digit into `digits`, if given.
 */
const digitRun = (d: TypedArrayKeyOperands, digits?: number, zeros?: number): NeutralInstr[] =>
  whileLoopInstrs([
    ...isDigit(),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    ...(digits === undefined ? [] : increment(digits)),
    ...is(ZERO),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        get(L.count),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: increment(L.count),
          else: zeros === undefined ? [] : increment(zeros),
        },
      ],
      else: [...increment(L.count), get(L.count), set(L.significant)],
    },
    ...advance,
    ...peek(d),
  ]);

const keyString = (d: TypedArrayKeyOperands): NeutralInstr[] => [
  get(1),
  { op: "value.to_object" },
  { op: "object.as", type: d.strings.anyStrTypeIdx },
];

/** The answer for a numeric key that the scan does not decide. */
const longKeyAnswer = (d: TypedArrayKeyOperands): NeutralInstr[] => {
  const { longKey } = d;
  if ("abort" in longKey) return [{ op: "call", funcIdx: longKey.abort }, { op: "unreachable" }];
  return [
    ...ordinaryUnless([
      get(1),
      { op: "call", funcIdx: longKey.toNumber },
      { op: "call", funcIdx: longKey.toString },
      ...keyString(d),
      { op: "call", funcIdx: longKey.equals },
    ]),
    ...answer(PAST),
  ];
};

/** A realm TypedArray and a String key that is no array index, flattened into the scan's locals; else the answer. */
const flattenedKey = (d: TypedArrayKeyOperands): NeutralInstr[] => [
  ...ordinaryUnless(isBranded(d, 0, REALM_BRAND.typedArray)),
  get(1),
  { op: "call", funcIdx: d.arrayIndex },
  { op: "i64.const", value: 0n },
  { op: "i64.ge_s" },
  ifEmpty([get(1), { op: "call", funcIdx: d.arrayIndex }, { op: "f64.convert_i64_s" }, { op: "return" }]),
  ...ordinaryUnless([get(1), { op: "value.to_object" }, { op: "object.is", type: d.strings.anyStrTypeIdx }]),
  ...keyString(d),
  { op: "call", funcIdx: d.strings.flatten },
  set(L.flat),
  get(L.flat),
  { op: "record.get", type: d.strings.nativeStrTypeIdx, field: 0 },
  set(L.length),
  get(L.flat),
  { op: "record.get", type: d.strings.nativeStrTypeIdx, field: 1 },
  set(L.offset),
];

/** An optional sign, then `Infinity` or `NaN` (answered), or the integer part: one `0`, or digits from a non-zero one. */
const signAndInteger = (d: TypedArrayKeyOperands): NeutralInstr[] => [
  ...peek(d),
  ...is(MINUS),
  ifEmpty(advance),
  ...restIs(d, "Infinity"),
  get(L.at),
  { op: "i32.eqz" },
  ...restIs(d, "NaN"),
  { op: "i32.and" },
  { op: "i32.or" },
  ifEmpty(answer(PAST)),
  ...peek(d),
  ...is(ZERO),
  {
    op: "if",
    blockType: { kind: "empty" },
    then: [i32(1), set(L.zeroInteger), ...advance, i32(1), set(L.integerDigits)],
    else: [...ordinaryUnless(isDigit(ZERO + 1)), ...digitRun(d, L.integerDigits)],
  },
];

/** A fraction: `.`, then at least one digit, the last not `0`. */
const fraction = (d: TypedArrayKeyOperands): NeutralInstr[] => [
  ...peek(d),
  ...is(DOT),
  ifEmpty([
    ...advance,
    ...peek(d),
    ...ordinaryUnless(isDigit()),
    ...digitRun(d, undefined, L.leadingZeros),
    ...unitAt(d, -1),
    i32(ZERO),
    { op: "i32.eq" },
    ifEmpty(answer(ORDINARY)),
  ]),
];

/**
 * An exponent after a one-digit non-zero integer part: `e`, a sign, then digits from a non-zero one, where the
 * magnitude is at least 1e21 or below 1e-6.
 */
const exponentForm = (d: TypedArrayKeyOperands): NeutralInstr[] => [
  ...ordinaryUnless([
    get(L.integerDigits),
    i32(1),
    { op: "i32.eq" },
    get(L.zeroInteger),
    { op: "i32.eqz" },
    { op: "i32.and" },
  ]),
  ...advance,
  ...peek(d),
  ...is(MINUS),
  set(L.exponentNegative),
  ...ordinaryUnless([...is(PLUS), get(L.exponentNegative), { op: "i32.or" }]),
  ...advance,
  ...peek(d),
  ...ordinaryUnless(isDigit(ZERO + 1)),
  ...whileLoopInstrs([
    ...isDigit(),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    get(L.exponent),
    i32(10),
    { op: "i32.mul" },
    get(L.char),
    { op: "i32.add" },
    i32(ZERO),
    { op: "i32.sub" },
    set(L.exponent),
    get(L.exponent),
    i32(EXPONENT_LIMIT),
    { op: "i32.gt_u" },
    ifEmpty(longKeyAnswer(d)),
    ...advance,
    ...peek(d),
  ]),
  ...ordinaryUnless([
    get(L.exponent),
    get(L.exponentNegative),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [i32(LEADING_ZEROS + 2)],
      else: [i32(DECIMAL_DIGITS)],
    },
    { op: "i32.ge_u" },
  ]),
];

/** The decimal form, where the magnitude is below 1e21 and, but for zero, at least 1e-6. */
const decimalForm: NeutralInstr[] = ordinaryUnless([
  get(L.integerDigits),
  i32(DECIMAL_DIGITS),
  { op: "i32.le_u" },
  get(L.leadingZeros),
  i32(LEADING_ZEROS),
  { op: "i32.le_u" },
  { op: "i32.and" },
]);

export function buildTypedArrayKeyDefinition(d: TypedArrayKeyOperands): { locals: LocalDef[]; body: NeutralInstr[] } {
  const i32Locals = Object.keys(L)
    .slice(1)
    .map((name): LocalDef => ({ name, type: { kind: "i32" } }));
  return {
    locals: [{ name: "flat", type: { kind: "ref_null", typeIdx: d.strings.nativeStrTypeIdx } }, ...i32Locals],
    body: [
      ...flattenedKey(d),
      ...signAndInteger(d),
      ...fraction(d),
      ...peek(d),
      ...is(E),
      { op: "if", blockType: { kind: "empty" }, then: exponentForm(d), else: decimalForm },
      ...ordinaryUnless([get(L.at), get(L.length), { op: "i32.eq" }]),
      ...ordinaryUnless([get(L.significant), i32(MOST_DIGITS), { op: "i32.le_u" }]),
      get(L.significant),
      i32(EXACT_DIGITS),
      { op: "i32.gt_u" },
      ifEmpty(longKeyAnswer(d)),
      ...answer(PAST),
    ],
  };
}
