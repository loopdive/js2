// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9242) `Number.prototype.toLocaleString()` without arguments, as an engine with the locale `en-US` writes it: at
 * most three fraction digits, and a comma between each three whole ones.
 *
 * Those engines round the shortest digits that round-trip, a half away from zero (`1.0005` is `1.001`, though the
 * double lies below it). So this body rewrites the text of ToString(x), which the caller formatted: `-`?, whole
 * digits with an optional `.` and fraction, and an optional `e±k`. A negative `k` is -7 or less: that number is `0`.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  equals,
  f64Const,
  i32Const,
  i32Local,
  ifEmpty,
  inRangeInstrs,
  increment,
  localGet,
  localSet,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { type StringScanBindings, type StringScanDefinition, stringScan } from "./string-scan.js";
import { C_COMMA, C_DOT, C_LC_E, C_MINUS, C_NINE, C_ZERO } from "./string-number-grammar.js";

const INFINITY_SIGN = 0x221e;
const FRACTION_DIGITS = 3;
const GROUP = 3;
const [TEXT, VALUE] = [0, 1];

/** The scan's frame, and the digits it read, behind a `0` that takes a carry. The first `whole` of them are whole. */
function localeTextFrame(bindings: StringScanBindings) {
  const type = bindings.nativeStrDataTypeIdx;
  const scan = stringScan(
    bindings,
    {
      digits: { name: "digits", type: { kind: "ref", typeIdx: type } },
      count: i32Local("count"),
      whole: i32Local("whole"),
      // After `e`: the exponent, and whether it is negative.
      scientific: i32Local("scientific"),
      shift: i32Local("shift"),
      tiny: i32Local("tiny"),
    },
    2,
  );
  const { at } = scan;
  return {
    ...scan,
    put: (...unit: NeutralInstr[]) => scan.put(unit),
    newOut: (): NeutralInstr[] => [{ op: "sequence.new_default", type }, localSet(at.out)],
    digitAt: (...index: NeutralInstr[]): NeutralInstr[] => [
      localGet(at.digits),
      ...index,
      { op: "sequence.get_unsigned", type },
    ],
    setDigit: (index: NeutralInstr, ...value: NeutralInstr[]): NeutralInstr[] => [
      localGet(at.digits),
      index,
      ...value,
      { op: "sequence.set", type },
    ],
  };
}
type LocaleTextFrame = ReturnType<typeof localeTextFrame>;

/** `digits`, `count` and `whole` from the text. */
function readDigits({ at, prelude, loop, put, setDigit }: LocaleTextFrame): NeutralInstr[] {
  const digit: NeutralInstr[] = [
    localGet(at.scientific),
    ifEmpty(
      [
        localGet(at.shift),
        i32Const(10),
        { op: "i32.mul" },
        localGet(at.c),
        i32Const(C_ZERO),
        { op: "i32.sub" },
        { op: "i32.add" },
        localSet(at.shift),
      ],
      put(localGet(at.c)),
    ),
  ];
  return [
    ...prelude([i32Const(1), { op: "i32.add" }]),
    ...put(i32Const(C_ZERO)),
    ...loop([
      ...inRangeInstrs([localGet(at.c)], C_ZERO, C_NINE),
      ifEmpty(digit),
      ...equals(at.c, C_DOT),
      ifEmpty([localGet(at.n), localSet(at.whole)]),
      ...equals(at.c, C_LC_E),
      ifEmpty([i32Const(1), localSet(at.scientific)]),
      ...equals(at.c, C_MINUS),
      ifEmpty([localGet(at.scientific), localSet(at.tiny)]),
    ]),
    localGet(at.out),
    localSet(at.digits),
    localGet(at.n),
    localSet(at.count),
    localGet(at.whole),
    ifEmpty([], [localGet(at.count), localSet(at.whole)]),
    localGet(at.tiny),
    ifEmpty(
      [...setDigit(i32Const(1), i32Const(C_ZERO)), i32Const(2), localSet(at.whole), i32Const(2), localSet(at.count)],
      [localGet(at.whole), localGet(at.shift), { op: "i32.add" }, localSet(at.whole)],
    ),
  ];
}

/** Drops the digits past the third of the fraction, and the zeros at its end. */
function roundFraction({ at, digitAt, setDigit }: LocaleTextFrame): NeutralInstr[] {
  const lastWritten: NeutralInstr[] = [localGet(at.whole), i32Const(FRACTION_DIGITS), { op: "i32.add" }];
  // The first digit is a `0`, so a carry over nines always ends.
  const carry: NeutralInstr[] = [
    localGet(at.count),
    localSet(at.i),
    ...whileLoopInstrs([
      ...increment(at.i, -1),
      ...digitAt(localGet(at.i)),
      i32Const(C_NINE),
      { op: "i32.ne" },
      { op: "br_if", depth: 1 },
      ...setDigit(localGet(at.i), i32Const(C_ZERO)),
    ]),
    ...setDigit(localGet(at.i), ...digitAt(localGet(at.i)), i32Const(1), { op: "i32.add" }),
  ];
  return [
    ...lastWritten,
    localGet(at.count),
    { op: "i32.lt_s" },
    ifEmpty([
      ...lastWritten,
      localSet(at.count),
      ...digitAt(localGet(at.count)),
      i32Const(C_ZERO + 5),
      { op: "i32.ge_u" },
      ifEmpty(carry),
    ]),
    ...whileLoopInstrs([
      localGet(at.count),
      localGet(at.whole),
      { op: "i32.le_s" },
      { op: "br_if", depth: 1 },
      ...digitAt(localGet(at.count), i32Const(1), { op: "i32.sub" }),
      i32Const(C_ZERO),
      { op: "i32.ne" },
      { op: "br_if", depth: 1 },
      ...increment(at.count, -1),
    ]),
  ];
}

/** Writes the whole digits in groups, then the point and the fraction, if any is left. */
function writeDigits({ at, digitAt, put }: LocaleTextFrame): NeutralInstr[] {
  const following: NeutralInstr[] = [
    localGet(at.whole),
    i32Const(1),
    { op: "i32.sub" },
    localGet(at.i),
    { op: "i32.sub" },
  ];
  return [
    // The place for the carry is written only if it took one.
    ...digitAt(i32Const(0)),
    i32Const(C_ZERO),
    { op: "i32.eq" },
    localSet(at.i),
    ...counterLoopInstrs({
      i: at.i,
      bound: [localGet(at.whole)],
      body: [
        // A large number's text leaves its last zeros to the exponent.
        i32Const(C_ZERO),
        localSet(at.c),
        localGet(at.i),
        localGet(at.count),
        { op: "i32.lt_s" },
        ifEmpty([...digitAt(localGet(at.i)), localSet(at.c)]),
        ...put(localGet(at.c)),
        ...following,
        i32Const(0),
        { op: "i32.ne" },
        ...following,
        i32Const(GROUP),
        { op: "i32.rem_u" },
        { op: "i32.eqz" },
        { op: "i32.and" },
        ifEmpty(put(i32Const(C_COMMA))),
      ],
    }),
    localGet(at.count),
    localGet(at.whole),
    { op: "i32.gt_s" },
    ifEmpty([
      ...put(i32Const(C_DOT)),
      ...counterLoopInstrs({ i: at.i, bound: [localGet(at.count)], body: put(...digitAt(localGet(at.i))) }),
    ]),
  ];
}

/** `(text: externref, value: f64) -> externref`, where `text` is ToString(value). */
export function buildNumberLocaleTextBody(bindings: StringScanBindings): StringScanDefinition {
  const frame = localeTextFrame(bindings);
  const { at, locals, put } = frame;
  return {
    locals,
    body: [
      localGet(VALUE),
      localGet(VALUE),
      { op: "f64.ne" },
      ifEmpty([localGet(TEXT), { op: "return" }]),
      ...readDigits(frame),
      ...roundFraction(frame),
      // Less than a comma for each whole digit, the sign, the point and the fraction.
      localGet(at.whole),
      i32Const(2),
      { op: "i32.mul" },
      i32Const(2 + FRACTION_DIGITS),
      { op: "i32.add" },
      ...frame.newOut(),
      i32Const(0),
      localSet(at.n),
      // The sign of -0 is written too, which ToString leaves out.
      f64Const(1),
      localGet(VALUE),
      { op: "f64.copysign" },
      f64Const(0),
      { op: "f64.lt" },
      ifEmpty(put(i32Const(C_MINUS))),
      localGet(VALUE),
      { op: "f64.abs" },
      f64Const(Infinity),
      { op: "f64.eq" },
      ifEmpty(put(i32Const(INFINITY_SIGN)), writeDigits(frame)),
      ...frame.answer(),
    ],
  };
}
