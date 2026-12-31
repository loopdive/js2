// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7350) QuoteJSONString of ECMA-262 §25.5.4.3 over the UTF-16 code units of a text: short escapes, `\u00XX` for the
// other control characters, `\uXXXX` for a lone surrogate. All other units, those of a valid pair included, are copied.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  equals,
  i32Const,
  i32If,
  i32Local,
  ifEmpty,
  increment,
  inRangeInstrs,
  localGet,
  localSet,
  localSlotTable,
  objectAs,
  shifted,
} from "./emit-idioms.js";
import { C_LC_A, hexDigitCodeUnit } from "./string-number-grammar.js";
import { flattenStringParam } from "./string-flatten-bodies.js";
import { nativeStringBoundsInstrs, type NativeStringLayout } from "./string-layouts.js";
import { copyStringUnits } from "./string-unit-copy.js";

const C_QUOTE = 34; // '"'
const C_BACKSLASH = 92; // '\'
const C_LC_U = 117; // 'u'
/** The control characters with a short escape, and its letter: b, t, n, f, r. */
const CONTROL_LETTERS: readonly (readonly [unit: number, letter: number])[] = [
  [0x08, 0x62],
  [0x09, 0x74],
  [0x0a, 0x6e],
  [0x0c, 0x66],
  [0x0d, 0x72],
];
// The high and the low surrogates, and what the top five bits of all of them are.
const SURR_HIGH_LO = 0xd800;
const SURR_HIGH_HI = 0xdbff;
const SURR_LOW_LO = 0xdc00;
const SURR_LOW_HI = 0xdfff;
const SURR_MASK = 0xf800;
const SURR_BITS = 0xd800;

/** What the pieces below work on: the string `data` from `off` to `end`, its unit `c` at `i`, `out` with the place `w`. */
interface QuoteLocals {
  readonly data: number;
  readonly off: number;
  readonly end: number;
  readonly i: number;
  readonly c: number;
  readonly out: number;
  readonly w: number;
  /** A neighbour of `c`. */
  readonly nb: number;
}

/** What to do with a code unit: a backslash and the letter that is pushed, `\uXXXX`, or the unit itself. */
interface QuoteArms {
  readonly short: (letter: NeutralInstr) => NeutralInstr[];
  readonly unicode: NeutralInstr[];
  readonly itself: NeutralInstr[];
}

/** The steps on one code unit, shared with the writer of plain data (#9239). `d` is the type of the code units. */
export function quoteSteps(d: number, at: QuoteLocals) {
  const c = localGet(at.c);
  /** Appends the code unit that `value` leaves. */
  const put = (value: readonly NeutralInstr[]): NeutralInstr[] => [
    localGet(at.out),
    localGet(at.w),
    ...value,
    { op: "sequence.set", type: d },
    ...increment(at.w),
  ];

  /** Whether c stands for itself without a look at its neighbours: no quote, backslash, control character or surrogate. */
  const isPlain: NeutralInstr[] = [
    c,
    i32Const(C_BACKSLASH),
    { op: "i32.gt_u" },
    i32If(
      [c, i32Const(SURR_MASK), { op: "i32.and" }, i32Const(SURR_BITS), { op: "i32.ne" }],
      [
        c,
        i32Const(0x20),
        { op: "i32.ge_u" },
        ...[C_QUOTE, C_BACKSLASH].flatMap((unit): NeutralInstr[] => [
          c,
          i32Const(unit),
          { op: "i32.ne" },
          { op: "i32.and" },
        ]),
      ],
    ),
  ];

  /** Whether the unit at i + step, asked for only where it `exists`, is missing or outside of [lo, hi]. */
  const isAlone = (exists: readonly NeutralInstr[], step: number, lo: number, hi: number): NeutralInstr[] => [
    ...exists,
    i32If(
      [
        localGet(at.data),
        localGet(at.i),
        i32Const(step),
        { op: "i32.add" },
        { op: "sequence.get_unsigned", type: d },
        localSet(at.nb),
        ...inRangeInstrs([localGet(at.nb)], lo, hi),
      ],
      [i32Const(0)],
    ),
    { op: "i32.eqz" },
  ];
  const hasNext: NeutralInstr[] = [
    localGet(at.i),
    i32Const(1),
    { op: "i32.add" },
    localGet(at.end),
    { op: "i32.lt_u" },
  ];
  const hasPrevious: NeutralInstr[] = [localGet(at.i), localGet(at.off), { op: "i32.gt_u" }];
  /** Whether the surrogate c lacks its partner, which follows a high one and stands before a low one. */
  const isLone: NeutralInstr[] = [
    c,
    i32Const(SURR_LOW_LO),
    { op: "i32.lt_u" },
    i32If(isAlone(hasNext, 1, SURR_LOW_LO, SURR_LOW_HI), isAlone(hasPrevious, -1, SURR_HIGH_LO, SURR_HIGH_HI)),
  ];

  /** The arm for a c that is not plain. `choose` makes the conditionals, for arms with or without a result. */
  const escaped = (
    choose: (then: NeutralInstr[], otherwise: NeutralInstr[]) => NeutralInstr,
    { short, unicode, itself }: QuoteArms,
  ): NeutralInstr[] => [
    c,
    i32Const(0x20),
    { op: "i32.ge_u" },
    choose(
      [c, i32Const(C_BACKSLASH), { op: "i32.le_u" }, choose(short(c), [...isLone, choose(unicode, itself)])],
      CONTROL_LETTERS.reduceRight(
        (rest, [unit, letter]) => [...equals(at.c, unit), choose(short(i32Const(letter)), rest)],
        unicode,
      ),
    ),
  ];

  const hexDigit = (shift: number): NeutralInstr[] => put(hexDigitCodeUnit(shifted(at.c, shift, 0xf), C_LC_A));
  const writeEscaped = escaped(ifEmpty, {
    short: (letter) => [...put([i32Const(C_BACKSLASH)]), ...put([letter])],
    unicode: [...put([i32Const(C_BACKSLASH)]), ...put([i32Const(C_LC_U)]), ...[12, 8, 4, 0].flatMap(hexDigit)],
    itself: put([c]),
  });

  return { put, isPlain, escaped, writeEscaped };
}

/**
 * (#8363) `(text: externref) -> externref`, the realm's `js.object.json-quote`. The first pass finds how long the quoted
 * text gets. If nothing in it needs an escape, the text is copied as a whole; otherwise a second pass writes it.
 */
export function buildJsonQuoteDefinition(
  { anyStrTypeIdx, nativeStrTypeIdx, nativeStrDataTypeIdx: type }: NativeStringLayout,
  flattenHandle: FuncHandle,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const { at, locals } = localSlotTable(1, {
    flat: { name: "flat", type: { kind: "ref", typeIdx: nativeStrTypeIdx } },
    data: { name: "data", type: { kind: "ref", typeIdx: type } },
    off: i32Local("off"),
    end: i32Local("end"),
    i: i32Local("i"),
    c: i32Local("c"),
    nb: i32Local("nb"),
    size: i32Local("size"),
    out: { name: "out", type: { kind: "ref", typeIdx: type } },
    w: i32Local("w"),
  });
  const { put, isPlain, escaped, writeEscaped } = quoteSteps(type, at);
  /** Runs `plain` or `other` with each code unit in `c`. */
  const eachUnit = (plain: NeutralInstr[], other: NeutralInstr[]): NeutralInstr[] => [
    localGet(at.off),
    localSet(at.i),
    ...counterLoopInstrs<NeutralInstr>({
      i: at.i,
      bound: [localGet(at.end)],
      body: [
        localGet(at.data),
        localGet(at.i),
        { op: "sequence.get_unsigned", type },
        localSet(at.c),
        ...isPlain,
        ifEmpty(plain, other),
      ],
    }),
  ];
  const length: NeutralInstr[] = [localGet(at.end), localGet(at.off), { op: "i32.sub" }];
  const extraUnits = escaped(i32If, { short: () => [i32Const(1)], unicode: [i32Const(5)], itself: [i32Const(0)] });
  return {
    locals,
    body: [
      ...flattenStringParam(anyStrTypeIdx, flattenHandle),
      objectAs(nativeStrTypeIdx),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.off, at.end),
      ...length,
      localSet(at.size),
      ...eachUnit([], [localGet(at.size), ...extraUnits, { op: "i32.add" }, localSet(at.size)]),
      localGet(at.size),
      i32Const(2),
      { op: "i32.add" },
      { op: "sequence.new_default", type },
      localSet(at.out),
      ...put([i32Const(C_QUOTE)]),
      localGet(at.size),
      ...length,
      { op: "i32.eq" },
      ifEmpty<NeutralInstr>(
        [
          ...copyStringUnits(type, {
            target: at.out,
            to: at.w,
            source: at.data,
            from: at.off,
            count: at.size,
            cursor: at.i,
          }),
          localGet(at.w),
          localGet(at.size),
          { op: "i32.add" },
          localSet(at.w),
        ],
        eachUnit(put([localGet(at.c)]), writeEscaped),
      ),
      ...put([i32Const(C_QUOTE)]),
      localGet(at.w),
      i32Const(0),
      localGet(at.out),
      { op: "record.new", type: nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
