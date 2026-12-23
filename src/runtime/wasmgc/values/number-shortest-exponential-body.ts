// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8803) `Number.prototype.toExponential()` of a finite number without fractionDigits (§21.1.3.2 step 10: f as
 * small as possible, so n holds the shortest digits that round-trip). Those are exactly the digits of ToString(x)
 * (Number::toString's Ryū output), so this body takes that text, already formatted by the caller, and rewrites it in
 * exponential notation: it generates no digit. Re-rounding x to the digit count instead would differ from the
 * shortest digits at a power of two, whose rounding interval is narrower below than above.
 *
 * ToString's text is `-`?, then integer digits with an optional `.` and fraction (`12300`, `0.0012`, `1.25`), or
 * one digit, an optional fraction and `e±k` (`1.5e-7`, `1e+21`). The significant digits are those from the first to
 * the last nonzero one; the exponent is the position of the first of them relative to the point, plus `k`.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  equals,
  i32Const,
  i32Local,
  ifEmpty,
  increment,
  localGet,
  localSet,
  localSlotTable,
} from "./emit-idioms.js";
import { NATIVE_STR_FIELD_LEN, flatStringField, nativeStringBoundsInstrs } from "./string-layouts.js";
import { C_DOT, C_LC_E, C_MINUS, C_PLUS, C_ZERO } from "./string-number-grammar.js";

export interface ShortestExponentialBindings {
  readonly nativeStrTypeIdx: number;
  readonly nativeStrDataTypeIdx: number;
  /** Instructions that read param 0 (a primitive string carried as `externref`) and leave a flat native string. */
  readonly flatString: () => readonly NeutralInstr[];
}

// The rewrite adds at most a point, `e`, a sign and three exponent digits to ToString's text.
const GROWTH = 6;

/** `(externref) -> externref`: ToString(x) of a finite x, as `toExponential()` writes it. */
export function buildNumberShortestExponentialBody({
  nativeStrTypeIdx,
  nativeStrDataTypeIdx: data,
  flatString,
}: ShortestExponentialBindings): { locals: LocalDef[]; body: NeutralInstr[] } {
  const buffer = { kind: "ref", typeIdx: data } as const;
  const { at, locals } = localSlotTable(1, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    text: { name: "text", type: buffer },
    end: i32Local("end"),
    i: i32Local("i"),
    c: i32Local("c"),
    out: { name: "out", type: buffer },
    n: i32Local("n"),
    // The significant digits written, the output length after the last nonzero one, and the decimal exponent.
    significant: i32Local("significant"),
    kept: i32Local("kept"),
    exponent: i32Local("exponent"),
    point: i32Local("point"),
    // After `e`: ToString's own exponent and its sign.
    scientific: i32Local("scientific"),
    shift: i32Local("shift"),
    shiftSign: i32Local("shiftSign"),
  });
  const put = (...unit: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.out),
    localGet(at.n),
    ...unit,
    { op: "sequence.set", type: data },
    ...increment(at.n),
  ];
  const putDigit = (...value: NeutralInstr[]): NeutralInstr[] => put(...value, i32Const(C_ZERO), { op: "i32.add" });
  const digitValue: NeutralInstr[] = [localGet(at.c), i32Const(C_ZERO), { op: "i32.sub" }];

  // A digit of the mantissa: a significant one is written (a point after the first), and moves the exponent while
  // it is left of the point; a leading zero right of the point moves it the other way.
  const mantissaDigit: NeutralInstr[] = [
    localGet(at.significant),
    ...equals(at.c, C_ZERO),
    { op: "i32.eqz" },
    { op: "i32.or" },
    ifEmpty(
      [
        localGet(at.point),
        ifEmpty([], increment(at.exponent)),
        ...equals(at.significant, 1),
        ifEmpty(put(i32Const(C_DOT))),
        ...put(localGet(at.c)),
        ...increment(at.significant),
        ...equals(at.c, C_ZERO),
        ifEmpty([], [localGet(at.n), localSet(at.kept)]),
      ],
      [localGet(at.point), ifEmpty(increment(at.exponent, -1))],
    ),
  ];
  const digit: NeutralInstr[] = [
    localGet(at.scientific),
    ifEmpty(
      [localGet(at.shift), i32Const(10), { op: "i32.mul" }, ...digitValue, { op: "i32.add" }, localSet(at.shift)],
      mantissaDigit,
    ),
  ];
  const unit: NeutralInstr[] = [
    ...equals(at.c, C_MINUS),
    ifEmpty(
      [localGet(at.scientific), ifEmpty([i32Const(-1), localSet(at.shiftSign)], put(i32Const(C_MINUS)))],
      [
        ...equals(at.c, C_LC_E),
        ifEmpty(
          [i32Const(1), localSet(at.scientific)],
          [
            ...equals(at.c, C_DOT),
            ifEmpty([i32Const(1), localSet(at.point)], [...equals(at.c, C_PLUS), ifEmpty([], digit)]),
          ],
        ),
      ],
    ),
  ];

  const exponentDigits: NeutralInstr[] = [
    ...put(i32Const(C_LC_E)),
    localGet(at.exponent),
    i32Const(0),
    { op: "i32.lt_s" },
    ifEmpty(
      [...put(i32Const(C_MINUS)), i32Const(0), localGet(at.exponent), { op: "i32.sub" }, localSet(at.exponent)],
      put(i32Const(C_PLUS)),
    ),
    localGet(at.exponent),
    i32Const(100),
    { op: "i32.ge_s" },
    ifEmpty(putDigit(localGet(at.exponent), i32Const(100), { op: "i32.div_u" })),
    localGet(at.exponent),
    i32Const(10),
    { op: "i32.ge_s" },
    ifEmpty(putDigit(localGet(at.exponent), i32Const(10), { op: "i32.div_u" }, i32Const(10), { op: "i32.rem_u" })),
    ...putDigit(localGet(at.exponent), i32Const(10), { op: "i32.rem_u" }),
  ];

  return {
    locals,
    body: [
      ...flatString(),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.text, at.i, at.end),
      ...flatStringField(at.flat, nativeStrTypeIdx, NATIVE_STR_FIELD_LEN),
      i32Const(GROWTH),
      { op: "i32.add" },
      { op: "sequence.new_default", type: data },
      localSet(at.out),
      i32Const(-1),
      localSet(at.exponent),
      i32Const(1),
      localSet(at.shiftSign),
      ...counterLoopInstrs({
        i: at.i,
        bound: [localGet(at.end)],
        body: [localGet(at.text), localGet(at.i), { op: "sequence.get_unsigned", type: data }, localSet(at.c), ...unit],
      }),
      // Zero has no significant digit: §21.1.3.2 step 9 answers `0e+0`.
      localGet(at.significant),
      ifEmpty([localGet(at.kept), localSet(at.n)], [...put(i32Const(C_ZERO)), i32Const(0), localSet(at.exponent)]),
      localGet(at.exponent),
      localGet(at.shift),
      localGet(at.shiftSign),
      { op: "i32.mul" },
      { op: "i32.add" },
      localSet(at.exponent),
      ...exponentDigits,
      localGet(at.n),
      i32Const(0),
      localGet(at.out),
      { op: "record.new", type: nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
