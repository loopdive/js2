// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7350) QuoteJSONString of ECMA-262 §25.5.4.3 over the UTF-16 code units of a text: short escapes, `\u00XX` for the
// other control characters, `\uXXXX` for a lone surrogate. All other units, those of a valid pair included, are copied.
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  counterLoopInstrs,
  i32Const,
  i32If,
  i32Local,
  ifEmpty,
  localGet,
  localSet,
  localSlotTable,
  objectAs,
} from "./emit-idioms.js";
import { C_LC_A, hexDigitCodeUnit } from "./string-number-grammar.js";
import { flattenStringParam } from "./string-flatten-bodies.js";
import { nativeStringBoundsInstrs, type NativeStringLayout } from "./string-layouts.js";

const C_QUOTE = 34; // '"'
const C_BACKSLASH = 92; // '\'
const C_LC_U = 117; // 'u'
/** The code units that are escaped with one letter, and that letter: `"`, `\\`, `\b`, `\t`, `\n`, `\f`, `\r`. */
const SHORT_ESCAPES: readonly (readonly [unit: number, letter: number])[] = [
  [C_QUOTE, C_QUOTE],
  [C_BACKSLASH, C_BACKSLASH],
  [0x08, 0x62],
  [0x09, 0x74],
  [0x0a, 0x6e],
  [0x0c, 0x66],
  [0x0d, 0x72],
];
// UTF-16 surrogate ranges (well-formed JSON.stringify, ES2019 §25.5.4.3):
// a lone surrogate code unit must be escaped as \uXXXX; a valid high+low pair
// is copied through verbatim (the astral code point).
const SURR_HIGH_LO = 0xd800; // high (leading) surrogate range 0xD800..0xDBFF
const SURR_HIGH_HI = 0xdbff;
const SURR_LOW_LO = 0xdc00; // low (trailing) surrogate range 0xDC00..0xDFFF
const SURR_LOW_HI = 0xdfff;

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

/** The steps on one code unit, shared with the writer of plain data (#9239). `d` is the type of the code units. */
export function qQuoteBuilders(
  d: number,
  at: QuoteLocals,
): {
  /** Appends the code unit that `value` leaves. */
  put: (value: readonly NeutralInstr[]) => NeutralInstr[];
  isPlain: NeutralInstr[];
  widthExpr: NeutralInstr[];
  fillCharDispatch: NeutralInstr[];
} {
  const cEq = (code: number): NeutralInstr[] => [localGet(at.c), i32Const(code), { op: "i32.eq" }];
  // append code unit (value pushed by `valueInstrs`) into out[w]; w++
  const put = (valueInstrs: readonly NeutralInstr[]): NeutralInstr[] => [
    localGet(at.out),
    localGet(at.w),
    ...valueInstrs,
    { op: "sequence.set", type: d },
    localGet(at.w),
    i32Const(1),
    { op: "i32.add" },
    localSet(at.w),
  ];
  const putConst = (v: number): NeutralInstr[] => put([i32Const(v)]);

  // (local at `idx`) is in the inclusive unsigned range [lo, hi]  (leaves i32)
  const localInRange = (idx: number, lo: number, hi: number): NeutralInstr[] => [
    localGet(idx),
    i32Const(lo),
    { op: "i32.ge_u" },
    localGet(idx),
    i32Const(hi),
    { op: "i32.le_u" },
    { op: "i32.and" },
  ];

  // Whether the neighbour of c at i + step, asked for only where `exists`, is missing or outside of [lo, hi].
  const isAlone = (exists: readonly NeutralInstr[], step: number, lo: number, hi: number): NeutralInstr[] => [
    ...exists,
    i32If(
      [
        ...[localGet(at.data), localGet(at.i), i32Const(step), { op: "i32.add" } as const],
        { op: "sequence.get_unsigned", type: d },
        localSet(at.nb),
        ...localInRange(at.nb, lo, hi),
      ],
      [i32Const(0)],
    ),
    { op: "i32.eqz" },
  ];
  // A lone surrogate is escaped as \uXXXX. A high one makes a pair with the next unit, a low one with the unit before.
  const hasNext: NeutralInstr[] = [
    localGet(at.i),
    i32Const(1),
    { op: "i32.add" },
    localGet(at.end),
    { op: "i32.lt_u" },
  ];
  const hasPrevious: NeutralInstr[] = [localGet(at.i), localGet(at.off), { op: "i32.gt_u" }];
  const escapeSurr: NeutralInstr[] = [
    ...localInRange(at.c, SURR_HIGH_LO, SURR_HIGH_HI),
    i32If(isAlone(hasNext, 1, SURR_LOW_LO, SURR_LOW_HI), [
      ...localInRange(at.c, SURR_LOW_LO, SURR_LOW_HI),
      i32If(isAlone(hasPrevious, -1, SURR_HIGH_LO, SURR_HIGH_HI), [i32Const(0)]),
    ]),
  ];

  // width(c): '"','\',\b\t\n\f\r -> 2 ; ctrl (<0x20) or lone surrogate -> 6 ;
  // else 1 (verbatim, incl. code units of a valid surrogate pair)
  const widthExpr: NeutralInstr[] = [
    ...SHORT_ESCAPES.flatMap(([unit], i): NeutralInstr[] => (i ? [...cEq(unit), { op: "i32.or" }] : cEq(unit))),
    i32If(
      [i32Const(2)],
      [
        localGet(at.c),
        i32Const(0x20),
        { op: "i32.lt_s" },
        i32If([i32Const(6)], [...escapeSurr, i32If([i32Const(6)], [i32Const(1)])]),
      ],
    ),
  ];

  // Whether c stands for itself without a look at its neighbours: no quote, backslash, control character or surrogate.
  const isPlain: NeutralInstr[] = [
    localGet(at.c),
    i32Const(C_BACKSLASH),
    { op: "i32.gt_u" },
    i32If(
      [localGet(at.c), i32Const(0xf800), { op: "i32.and" }, i32Const(SURR_HIGH_LO), { op: "i32.ne" }],
      [
        localGet(at.c),
        i32Const(0x20),
        { op: "i32.ge_u" },
        ...[C_QUOTE, C_BACKSLASH].flatMap((unit): NeutralInstr[] => [
          localGet(at.c),
          i32Const(unit),
          { op: "i32.ne" },
          { op: "i32.and" },
        ]),
      ],
    ),
  ];

  // short escape: backslash + letter
  const emitShort = (letter: number): NeutralInstr[] => [...putConst(C_BACKSLASH), ...putConst(letter)];

  // Emit one hex digit for nibble `(c >> shift) & 0xf`, mapped '0'-'9'/'a'-'f' (§25.5.2.3 QuoteJSONString: lowercase).
  const emitHexNibble = (shift: number): NeutralInstr[] =>
    put(
      hexDigitCodeUnit(
        [
          localGet(at.c),
          ...(shift > 0 ? [i32Const(shift), { op: "i32.shr_u" } as NeutralInstr] : []),
          i32Const(0xf),
          { op: "i32.and" },
        ],
        C_LC_A,
      ),
    );

  // \uXXXX for control chars (U+0000–U+001F) and lone surrogates. All four hex
  // nibbles are emitted with the full 0-9/a-f mapping — for control chars the
  // top two nibbles are 0, reproducing the prior `\u00XX`; for surrogates the
  // top nibble is `d`, giving e.g. `\ud834`.
  const emitUnicode: NeutralInstr[] = [
    ...putConst(C_BACKSLASH),
    ...putConst(C_LC_U),
    ...emitHexNibble(12),
    ...emitHexNibble(8),
    ...emitHexNibble(4),
    ...emitHexNibble(0),
  ];

  // A code unit that no escape is for, such as one of a valid pair, stands for itself.
  const other: NeutralInstr[] = [
    localGet(at.c),
    i32Const(0x20),
    { op: "i32.lt_s" },
    ifEmpty(emitUnicode, [...escapeSurr, ifEmpty(emitUnicode, put([localGet(at.c)]))]),
  ];
  const fillCharDispatch = SHORT_ESCAPES.reduceRight(
    (rest, [unit, letter]) => [...cEq(unit), ifEmpty(emitShort(letter), rest)],
    other,
  );

  return { put, isPlain, widthExpr, fillCharDispatch };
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
  const { put, isPlain, widthExpr, fillCharDispatch } = qQuoteBuilders(type, at);
  const length: NeutralInstr[] = [localGet(at.end), localGet(at.off), { op: "i32.sub" }];
  /** Runs `body` with each code unit in `c`. */
  const eachUnit = (body: readonly NeutralInstr[]): NeutralInstr[] => [
    localGet(at.off),
    localSet(at.i),
    ...counterLoopInstrs<NeutralInstr>({
      i: at.i,
      bound: [localGet(at.end)],
      body: [localGet(at.data), localGet(at.i), { op: "sequence.get_unsigned", type }, localSet(at.c), ...body],
    }),
  ];
  const copy: NeutralInstr[] = [
    localGet(at.out),
    localGet(at.w),
    localGet(at.data),
    localGet(at.off),
    ...length,
    { op: "sequence.copy", to: type, from: type },
    localGet(at.w),
    ...length,
    { op: "i32.add" },
    localSet(at.w),
  ];
  return {
    locals,
    body: [
      ...flattenStringParam(anyStrTypeIdx, flattenHandle),
      objectAs(nativeStrTypeIdx),
      localSet(at.flat),
      ...nativeStringBoundsInstrs(nativeStrTypeIdx, at.flat, at.data, at.off, at.end),
      ...length,
      localSet(at.size),
      ...eachUnit([
        ...isPlain,
        ifEmpty<NeutralInstr>(
          [],
          [localGet(at.size), ...widthExpr, { op: "i32.add" }, i32Const(1), { op: "i32.sub" }, localSet(at.size)],
        ),
      ]),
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
        copy,
        eachUnit([...isPlain, ifEmpty<NeutralInstr>(put([localGet(at.c)]), fillCharDispatch)]),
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
