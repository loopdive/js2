// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2500, #8572) Native Encode (§19.2.6.5) and Decode (§19.2.6.6), shared by the legacy standalone natives
 * (`src/codegen/uri-encoding-native.ts`) and the realm's `encodeURI`, `encodeURIComponent`, `decodeURI` and
 * `decodeURIComponent` (`native-source-objects.ts`). The string is param 0 (`string-scan.ts`), the answer a fresh flat
 * native string.
 *
 * - Encode copies a code unit of the unescaped set; any other code point becomes the `%XX` of its UTF-8 octets
 *   (uppercase hex digits). An unpaired surrogate is a URIError.
 * - Decode copies any code unit but `%`; the `%XX` octets of one UTF-8 sequence become its code point, but an escape of
 *   the preserved set stays as it is spelled. Anything else after a `%` is a URIError.
 */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  blockLoop,
  equals,
  i32Const,
  i32If,
  i32Local,
  ifEmpty,
  increment,
  inRangeInstrs,
  localGet,
  localSet,
  shifted,
} from "./emit-idioms.js";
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

export interface UriBindings extends StringScanBindings {
  /** The parameters of the function, the string first. */
  readonly params: number;
  /** Leaves an i32: whether the function is `encodeURI` / `decodeURI`, which keep the reserved set as it is. */
  readonly keepsReserved: () => readonly NeutralInstr[];
  /** Throws the URIError. A new sequence each time: legacy's late import shift rewrites a call's index in place. */
  readonly malformed: () => NeutralInstr[];
}

/** The URIError's message (V8's). */
export const URI_MALFORMED = "URI malformed";

/** §19.2.6.5 step 4: the always unescaped set, `A-Z a-z 0-9` and `- . ! ~ * ' ( ) _`. */
const UNESCAPED: CodeUnitSet = [...ALPHANUMERIC, 0x2d, 0x2e, 0x21, 0x7e, 0x2a, [0x27, 0x29], 0x5f];
/** `encodeURI`'s extra unescaped set, which `decodeURI` preserves: `; / ? : @ & = + $ ,` and `#`. */
const RESERVED: CodeUnitSet = [[0x23, 0x24], 0x26, [0x2b, 0x2c], 0x2f, [0x3a, 0x3b], 0x3d, [0x3f, 0x40]];

const HIGH_SURROGATE = 0xd800;
const LOW_SURROGATE = 0xdc00;
const FIRST_ASTRAL = 0x10000;
/** The marker bits of a UTF-8 lead octet, by the length of its sequence. */
const LEAD_OCTET = { 1: 0, 2: 0xc0, 3: 0xe0, 4: 0xf0 } as const;
const CONTINUATION_OCTET = 0x80;

/** The code unit in local `unit` is in the reserved set the function keeps, as an i32. */
const keptReserved = ({ keepsReserved }: UriBindings, unit: number): NeutralInstr[] => [
  ...keepsReserved(),
  i32If(inCodeUnitSet(unit, RESERVED), [i32Const(0)]),
];

/** `local & mask === value`, an i32 truth value. */
const masked = (local: number, mask: number, value: number): NeutralInstr[] => [
  localGet(local),
  i32Const(mask),
  { op: "i32.and" },
  i32Const(value),
  { op: "i32.eq" },
];

/** `encodeURI` / `encodeURIComponent`: Encode of param 0. */
export function buildUriEncodeDefinition(bindings: UriBindings): StringScanDefinition {
  const { params, malformed } = bindings;
  const extra = { cp: i32Local("cp"), octet: i32Local("octet"), low: i32Local("low") };
  const scan = stringScan(bindings, extra, params);
  const { c, i, end, cp, octet, low } = scan.at;
  /** `%XX` of the octet `value` leaves. */
  const percent = (value: readonly NeutralInstr[]): NeutralInstr[] => [
    ...value,
    localSet(octet),
    ...scan.put([i32Const(PERCENT)]),
    ...scan.put(hexDigitCodeUnit(shifted(octet, 4, 0xf))),
    ...scan.put(hexDigitCodeUnit(shifted(octet, 0, 0xf))),
  ];
  /** The escapes of `cp`'s UTF-8 sequence of `length` octets (RFC 3629). */
  const utf8 = (length: keyof typeof LEAD_OCTET): NeutralInstr[] =>
    Array.from({ length }, (_, position) => {
      const shift = 6 * (length - 1 - position);
      const lead: NeutralInstr[] = [localGet(cp), i32Const(shift), { op: "i32.shr_u" }, i32Const(LEAD_OCTET[length])];
      const continuation = [...shifted(cp, shift, 0x3f), i32Const(CONTINUATION_OCTET)];
      return percent([...(position === 0 ? lead : continuation), { op: "i32.or" }]);
    }).flat();
  const upTo = (last: number, then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
    localGet(cp),
    i32Const(last),
    { op: "i32.le_u" },
    ifEmpty(then, otherwise),
  ];
  /** §11.1.4 CodePointAt with step 4.d.ii: `cp` of the pair at `i`, which moves to its low surrogate. */
  const pair: NeutralInstr[] = [
    ...increment(i),
    localGet(i),
    localGet(end),
    { op: "i32.ge_s" },
    ifEmpty(malformed()),
    ...scan.unitAt(0),
    localSet(low),
    ...masked(low, 0xfc00, LOW_SURROGATE),
    { op: "i32.eqz" },
    ifEmpty(malformed()),
    localGet(c),
    i32Const(HIGH_SURROGATE),
    { op: "i32.sub" },
    i32Const(10),
    { op: "i32.shl" },
    localGet(low),
    i32Const(LOW_SURROGATE),
    { op: "i32.sub" },
    { op: "i32.add" },
    i32Const(FIRST_ASTRAL),
    { op: "i32.add" },
    localSet(cp),
  ];
  return {
    locals: scan.locals,
    body: [
      // A code unit becomes at most the nine of three octets; a pair, the twelve of four.
      ...scan.prelude([i32Const(9), { op: "i32.mul" }]),
      ...scan.loop([
        ...inCodeUnitSet(c, UNESCAPED),
        ...keptReserved(bindings, c),
        { op: "i32.or" },
        ifEmpty(scan.put([localGet(c)]), [
          localGet(c),
          localSet(cp),
          ...masked(c, 0xfc00, LOW_SURROGATE),
          ifEmpty(malformed()),
          ...masked(c, 0xfc00, HIGH_SURROGATE),
          ifEmpty(pair),
          ...upTo(0x7f, utf8(1), upTo(0x7ff, utf8(2), upTo(0xffff, utf8(3), utf8(4)))),
        ]),
      ]),
      ...scan.answer(),
    ],
  };
}

/** `decodeURI` / `decodeURIComponent`: Decode of param 0. */
export function buildUriDecodeDefinition(bindings: UriBindings): StringScanDefinition {
  const { params, malformed } = bindings;
  // The code unit of a hex digit, the octet read, the continuation octets left, and the least code point that needs
  // the sequence's length.
  const extra = {
    digit: i32Local("digit"),
    octet: i32Local("octet"),
    left: i32Local("left"),
    cp: i32Local("cp"),
    least: i32Local("least"),
  };
  const scan = stringScan(bindings, extra, params);
  const { c, i, end, digit, octet, left, cp, least } = scan.at;
  /** §19.2.6.7 ParseHexOctet after the `%` at `i`: the `%XX` there into `octet`; `i` moves to its last digit. */
  const readOctet = (): NeutralInstr[] => [
    ...increment(i, 2),
    localGet(i),
    localGet(end),
    { op: "i32.ge_s" },
    ifEmpty(malformed()),
    ...scan.unitAt(-2),
    i32Const(PERCENT),
    { op: "i32.ne" },
    ifEmpty(malformed()),
    // -1, the value of no hex digit, leaves the octet negative from either position.
    ...hexDigitValue(scan.unitAt(-1), digit),
    i32Const(4),
    { op: "i32.shl" },
    ...hexDigitValue(scan.unitAt(0), digit),
    { op: "i32.or" },
    localSet(octet),
    localGet(octet),
    i32Const(0),
    { op: "i32.lt_s" },
    ifEmpty(malformed()),
  ];
  /** Step 4.c.vii: the code point of the sequence `octet` leads, into `cp`. */
  const sequence: NeutralInstr[] = [
    // The leading ones of the octet are the sequence's length: two to four.
    localGet(octet),
    i32Const(24),
    { op: "i32.shl" },
    i32Const(-1),
    { op: "i32.xor" },
    { op: "i32.clz" },
    i32Const(1),
    { op: "i32.sub" },
    localSet(left),
    ...inRangeInstrs([localGet(left)], 1, 3),
    { op: "i32.eqz" },
    ifEmpty(malformed()),
    localGet(octet),
    i32Const(0x3f),
    localGet(left),
    { op: "i32.shr_u" },
    { op: "i32.and" },
    localSet(cp),
    // Two octets hold 11 bits, three 16, four 21; a shorter sequence holds the code points below.
    i32Const(0x80),
    i32Const(2),
    localGet(left),
    i32Const(5),
    { op: "i32.mul" },
    { op: "i32.shl" },
    ...equals(left, 1),
    { op: "select" },
    localSet(least),
    blockLoop([
      ...increment(i),
      ...readOctet(),
      ...masked(octet, 0xc0, CONTINUATION_OCTET),
      { op: "i32.eqz" },
      ifEmpty(malformed()),
      localGet(cp),
      i32Const(6),
      { op: "i32.shl" },
      ...shifted(octet, 0, 0x3f),
      { op: "i32.or" },
      localSet(cp),
      ...increment(left, -1),
      localGet(left),
      { op: "br_if", depth: 0 },
    ]),
    // Neither an overlong sequence, nor a code point past U+10FFFF, nor a surrogate is valid UTF-8.
    localGet(cp),
    localGet(least),
    { op: "i32.lt_u" },
    localGet(cp),
    i32Const(0x10ffff),
    { op: "i32.gt_u" },
    { op: "i32.or" },
    ...inRangeInstrs([localGet(cp)], HIGH_SURROGATE, 0xdfff),
    { op: "i32.or" },
    ifEmpty(malformed()),
  ];
  /** §11.1.1 UTF16EncodeCodePoint of `cp`. */
  const putCodePoint: NeutralInstr[] = [
    localGet(cp),
    i32Const(FIRST_ASTRAL),
    { op: "i32.lt_u" },
    ifEmpty(scan.put([localGet(cp)]), [
      // The high surrogate's bias takes the 0x10000 off the code point's upper bits.
      ...scan.put([
        localGet(cp),
        i32Const(10),
        { op: "i32.shr_u" },
        i32Const(HIGH_SURROGATE - (FIRST_ASTRAL >> 10)),
        { op: "i32.add" },
      ]),
      ...scan.put([...shifted(cp, 0, 0x3ff), i32Const(LOW_SURROGATE), { op: "i32.or" }]),
    ]),
  ];
  return {
    locals: scan.locals,
    body: [
      // The answer is never longer than the input.
      ...scan.prelude([]),
      ...scan.loop([
        ...equals(c, PERCENT),
        ifEmpty(
          [
            ...readOctet(),
            localGet(octet),
            i32Const(0x80),
            { op: "i32.lt_u" },
            ifEmpty(
              [
                ...keptReserved(bindings, octet),
                ifEmpty(
                  [-2, -1, 0].flatMap((offset) => scan.put(scan.unitAt(offset))),
                  scan.put([localGet(octet)]),
                ),
              ],
              [...sequence, ...putCodePoint],
            ),
          ],
          scan.put([localGet(c)]),
        ),
      ]),
      ...scan.answer(),
    ],
  };
}
