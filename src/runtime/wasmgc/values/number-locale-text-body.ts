// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9242) `Number.prototype.toLocaleString()` without arguments, as an engine with the locale `en-US` writes it: at
 * most three fraction digits, and a comma between each three whole ones.
 *
 * Those engines round the shortest digits that round-trip, a half away from zero (`1.0005` is `1.001`, though the
 * double lies below it). So this body rewrites the text of ToString(x), which the caller formatted: `-`?, whole
 * digits with an optional `.` and fraction, and an optional `e±k`. A negative `k` starts at -7: such a number is `0`.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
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
  localSlotTable,
  whileLoopInstrs,
} from "./emit-idioms.js";
import type { ShortestExponentialBindings } from "./number-shortest-exponential-body.js";
import { nativeStringBoundsInstrs } from "./string-layouts.js";
import { C_DOT, C_LC_E, C_MINUS, C_NINE, C_ZERO } from "./string-number-grammar.js";

const COMMA = 0x2c;
const INFINITY_SIGN = 0x221e;
const FRACTION_DIGITS = 3;
const [TEXT, VALUE] = [0, 1];

/** `(text: externref, value: f64) -> externref`, where `text` is ToString(value). */
export function buildNumberLocaleTextBody({
  nativeStrTypeIdx,
  nativeStrDataTypeIdx: data,
  flatString,
}: ShortestExponentialBindings): { locals: LocalDef[]; body: NeutralInstr[] } {
  const buffer = { kind: "ref", typeIdx: data } as const;
  const { at, locals } = localSlotTable(2, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    text: { name: "text", type: buffer },
    end: i32Local("end"),
    i: i32Local("i"),
    c: i32Local("c"),
    // The number's digits behind a `0` that takes a carry, their count, and how many are whole.
    digits: { name: "digits", type: buffer },
    count: i32Local("count"),
    whole: i32Local("whole"),
    // After `e`: the exponent, and whether it is negative.
    scientific: i32Local("scientific"),
    shift: i32Local("shift"),
    tiny: i32Local("tiny"),
    out: { name: "out", type: buffer },
    n: i32Local("n"),
    started: i32Local("started"),
  });
  const digitAt = (...index: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.digits),
    ...index,
    { op: "sequence.get_unsigned", type: data },
  ];
  const setDigit = (index: number, ...value: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.digits),
    localGet(index),
    ...value,
    { op: "sequence.set", type: data },
  ];
  const put = (...unit: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.out),
    localGet(at.n),
    ...unit,
    { op: "sequence.set", type: data },
    ...increment(at.n),
  ];

  const addDigit: NeutralInstr[] = [
    localGet(at.scientific),
    ifEmpty(
      [
        localGet(at.shift),
        i32Const(10),
        { op: "i32.mul" },
        localGet(at.c),
        { op: "i32.add" },
        i32Const(C_ZERO),
        { op: "i32.sub" },
        localSet(at.shift),
      ],
      [...setDigit(at.count, localGet(at.c)), ...increment(at.count)],
    ),
  ];
  const readUnit: NeutralInstr[] = [
    localGet(at.text),
    localGet(at.i),
    { op: "sequence.get_unsigned", type: data },
    localSet(at.c),
    ...inRangeInstrs([localGet(at.c)], C_ZERO, C_NINE),
    ifEmpty(addDigit),
    ...equals(at.c, C_DOT),
    ifEmpty([localGet(at.count), localSet(at.whole)]),
    ...equals(at.c, C_LC_E),
    ifEmpty([i32Const(1), localSet(at.scientific)]),
    ...equals(at.c, C_MINUS),
    ifEmpty([localGet(at.scientific), localSet(at.tiny)]),
  ];
  const readDigits: NeutralInstr[] = [
    ...counterLoopInstrs({ i: at.i, bound: [localGet(at.end)], body: readUnit }),
    localGet(at.whole),
    ifEmpty([], [localGet(at.count), localSet(at.whole)]),
    localGet(at.tiny),
    ifEmpty(
      [i32Const(1), localSet(at.whole), i32Const(1), localSet(at.count)],
      [localGet(at.whole), localGet(at.shift), { op: "i32.add" }, localSet(at.whole)],
    ),
  ];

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
      ...setDigit(at.i, i32Const(C_ZERO)),
    ]),
    ...setDigit(at.i, ...digitAt(localGet(at.i)), i32Const(1), { op: "i32.add" }),
  ];
  const roundFraction: NeutralInstr[] = [
    localGet(at.whole),
    i32Const(FRACTION_DIGITS),
    { op: "i32.add" },
    localGet(at.count),
    { op: "i32.lt_s" },
    ifEmpty([
      localGet(at.whole),
      i32Const(FRACTION_DIGITS),
      { op: "i32.add" },
      localSet(at.count),
      ...digitAt(localGet(at.count)),
      i32Const(C_ZERO + 5),
      { op: "i32.ge_u" },
      ifEmpty(carry),
    ]),
    // Zeros at the fraction's end are not written.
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

  // How many whole digits follow the one at `i`.
  const following: NeutralInstr[] = [
    localGet(at.whole),
    i32Const(1),
    { op: "i32.sub" },
    localGet(at.i),
    { op: "i32.sub" },
  ];
  const writeWhole: NeutralInstr[] = counterLoopInstrs<NeutralInstr>({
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
      localGet(at.started),
      ...equals(at.c, C_ZERO),
      { op: "i32.eqz" },
      { op: "i32.or" },
      ...following,
      { op: "i32.eqz" },
      { op: "i32.or" },
      localSet(at.started),
      localGet(at.started),
      ifEmpty([
        ...put(localGet(at.c)),
        ...following,
        i32Const(0),
        { op: "i32.ne" },
        ...following,
        i32Const(3),
        { op: "i32.rem_u" },
        { op: "i32.eqz" },
        { op: "i32.and" },
        ifEmpty(put(i32Const(COMMA))),
      ]),
    ],
  });
  const writeFraction: NeutralInstr[] = [
    localGet(at.count),
    localGet(at.whole),
    { op: "i32.gt_s" },
    ifEmpty<NeutralInstr>([
      ...put(i32Const(C_DOT)),
      ...counterLoopInstrs<NeutralInstr>({
        i: at.i,
        bound: [localGet(at.count)],
        body: put(...digitAt(localGet(at.i))),
      }),
    ]),
  ];

  return {
    locals,
    body: [
      localGet(VALUE),
      localGet(VALUE),
      { op: "f64.ne" },
      ifEmpty<NeutralInstr>([localGet(TEXT), { op: "return" }]),
      ...flatString(),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.text, at.i, at.end),
      // The digits and the `0` before them.
      localGet(at.end),
      localGet(at.i),
      { op: "i32.sub" },
      i32Const(1),
      { op: "i32.add" },
      { op: "sequence.new_default", type: data },
      localSet(at.digits),
      ...setDigit(at.count, i32Const(C_ZERO)),
      ...increment(at.count),
      ...readDigits,
      ...roundFraction,
      // Less than a comma for each whole digit, the sign, the point and the fraction.
      localGet(at.whole),
      i32Const(2),
      { op: "i32.mul" },
      i32Const(2 + FRACTION_DIGITS),
      { op: "i32.add" },
      { op: "sequence.new_default", type: data },
      localSet(at.out),
      // The sign of -0 is written too, which ToString leaves out.
      f64Const(1),
      localGet(VALUE),
      { op: "f64.copysign" },
      f64Const(0),
      { op: "f64.lt" },
      ifEmpty(put(i32Const(C_MINUS))),
      i32Const(0),
      localSet(at.i),
      localGet(VALUE),
      { op: "f64.abs" },
      f64Const(Infinity),
      { op: "f64.eq" },
      ifEmpty(put(i32Const(INFINITY_SIGN)), [...writeWhole, ...writeFraction]),
      localGet(at.n),
      i32Const(0),
      localGet(at.out),
      { op: "record.new", type: nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
