// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8400) Native `escape` (Annex B §B.2.1.1) / `unescape` (§B.2.1.2) bodies, shared by the legacy standalone natives
 * (`src/codegen/escape-native.ts`, #3064) and the realm's global functions (`native-source-objects.ts`). Pure: each
 * builder reads only its bindings. Both take the string as `externref` in param 0, already ToString-converted by the
 * caller, and answer a fresh flat native string as `externref`. Both work on UTF-16 code units: no transcoding, no
 * surrogate pairing, no error case.
 *
 * - `escape`: a code unit of the unreserved set `A-Z a-z 0-9 @ * _ + - . /` is copied; one of 256 or more becomes
 *   `%uWXYZ`, any other `%XY` (uppercase hex digits).
 * - `unescape`: at a `%`, `%uXXXX` (four hex digits, when the string has them) or `%XX` (two) decodes to the one code
 *   unit they spell; otherwise the `%` is copied. Hex digits match in either case.
 */
import type { Instr } from "../../../wasm/model/instructions.js";
import { i32Const, i32Local, ifEmpty, localGet, localSet } from "./emit-idioms.js";
import { hexDigitCodeUnit, hexDigitValue } from "./string-number-grammar.js";
import {
  ALPHANUMERIC,
  type CodeUnitSet,
  inCodeUnitSet,
  PERCENT,
  stringScan,
  type StringScanBindings,
  type StringScanDefinition,
} from "./string-scan.js";

const LC_U = 0x75;

/** §B.2.1.1 step 4's unreserved set: `A-Z a-z 0-9 @ * _ + - . /`. */
const UNRESERVED: CodeUnitSet = [
  ...ALPHANUMERIC,
  0x40 /* @ */,
  0x2a /* * */,
  0x5f /* _ */,
  0x2b /* + */,
  0x2d /* - */,
  0x2e /* . */,
  0x2f /* / */,
];

/** `escape(string)`: `(externref) -> externref`, §B.2.1.1. */
export function buildEscapeDefinition(bindings: StringScanBindings): StringScanDefinition {
  const scan = stringScan(bindings, {});
  const { c } = scan.at;
  /** The hex digit of `c`'s nibble `shift` bits up, as a code unit. */
  const hex = (shift: number): Instr[] =>
    hexDigitCodeUnit([
      localGet(c),
      ...(shift === 0 ? [] : [i32Const(shift), { op: "i32.shr_u" } as Instr]),
      i32Const(0xf),
      { op: "i32.and" },
    ]);
  const percent = (...units: readonly Instr[][]): Instr[] => [[i32Const(PERCENT)], ...units].flatMap(scan.put);
  return {
    locals: scan.locals,
    body: [
      // Every code unit may become the six of `%uWXYZ`.
      ...scan.prelude([i32Const(6), { op: "i32.mul" }]),
      ...scan.loop([
        ...inCodeUnitSet(c, UNRESERVED),
        ifEmpty(scan.put([localGet(c)]), [
          localGet(c),
          i32Const(0x100),
          { op: "i32.ge_u" },
          ifEmpty(percent([i32Const(LC_U)], hex(12), hex(8), hex(4), hex(0)), percent(hex(4), hex(0))),
        ]),
      ]),
      ...scan.answer(),
    ],
  };
}

/** `unescape(string)`: `(externref) -> externref`, §B.2.1.2. */
export function buildUnescapeDefinition(bindings: StringScanBindings): StringScanDefinition {
  // Beyond the frame: the code unit being classified, up to four digit values, and whether `%uXXXX` decoded.
  const scan = stringScan(bindings, {
    ch: i32Local("ch"),
    d0: i32Local("d0"),
    d1: i32Local("d1"),
    d2: i32Local("d2"),
    d3: i32Local("d3"),
    done: i32Local("done"),
  });
  const { c, i, end, ch, done } = scan.at;
  const digits = [scan.at.d0, scan.at.d1, scan.at.d2, scan.at.d3];
  /** The string has `units` code units from `i` on. */
  const has = (units: number): Instr[] => [
    localGet(i),
    i32Const(units - 1),
    { op: "i32.add" },
    localGet(end),
    { op: "i32.lt_s" },
  ];
  /**
   * Reads the `count` code units from `i + first` as hex digits; when every one is, `c` becomes the code unit they
   * spell, `i` moves to the last of them, and `then` runs.
   */
  const decode = (first: number, count: number, then: readonly Instr[]): Instr[] => {
    const used = digits.slice(0, count);
    return [
      ...used.flatMap((digit, k) => [...hexDigitValue(scan.unitAt(first + k), ch), localSet(digit)]),
      ...used.flatMap((digit, k) => [
        localGet(digit),
        i32Const(0),
        { op: "i32.ge_s" } as Instr,
        ...(k === 0 ? [] : [{ op: "i32.and" } as Instr]),
      ]),
      ifEmpty([
        ...used.flatMap((digit, k) => [
          localGet(digit),
          ...(k === count - 1 ? [] : [i32Const(4 * (count - 1 - k)), { op: "i32.shl" } as Instr]),
          ...(k === 0 ? [] : [{ op: "i32.or" } as Instr]),
        ]),
        localSet(c),
        localGet(i),
        i32Const(first + count - 1),
        { op: "i32.add" },
        localSet(i),
        ...then,
      ]),
    ];
  };
  return {
    locals: scan.locals,
    body: [
      // The answer is never longer than the input.
      ...scan.prelude([]),
      ...scan.loop([
        localGet(c),
        i32Const(PERCENT),
        { op: "i32.eq" },
        ifEmpty([
          i32Const(0),
          localSet(done),
          ...has(6),
          ifEmpty([
            ...scan.unitAt(1),
            i32Const(LC_U),
            { op: "i32.eq" },
            ifEmpty(decode(2, 4, [i32Const(1), localSet(done)])),
          ]),
          localGet(done),
          { op: "i32.eqz" },
          ifEmpty([...has(3), ifEmpty(decode(1, 2, []))]),
        ]),
        ...scan.put([localGet(c)]),
      ]),
      ...scan.answer(),
    ],
  };
}
