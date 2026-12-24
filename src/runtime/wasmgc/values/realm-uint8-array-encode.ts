// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8332) The encoding of a Uint8Array's bytes as text (ES2026): toBase64 and toHex (§23.3.5, §23.3.7), one loop over
 * groups of bytes. The caller has validated the receiver, read the options and tested the bounds.
 */

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  equals,
  i32Const as i32,
  i32If,
  i32Local,
  increment,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  shifted,
  whileLoopInstrs,
} from "./emit-idioms.js";
import { carrierLocal, carrierOf, slotOf, viewLength, type Definition } from "./realm-buffer-bodies.js";
import {
  ALPHABET,
  PAD,
  alphabet,
  nibbleChar,
  sextetChar,
  type Uint8ArrayTextOperands,
} from "./realm-uint8-array-alphabets.js";

/** The locals of the encoding, after its parameters `(typedArray, alphabet, omitPadding)`. */
const OMIT_PADDING = 2;
const encodingLocals = (d: Uint8ArrayTextOperands) =>
  localSlotTable(3, {
    view: carrierLocal(d, "view"),
    out: { name: "out", type: { kind: "ref_null", typeIdx: d.strings.nativeStrDataTypeIdx } },
    count: i32Local("count"),
    /** The next byte and the next character. */
    at: i32Local("at"),
    written: i32Local("written"),
    /** Up to three bytes' bits and how many they are, and the six or four bits being written. */
    bits: i32Local("bits"),
    have: i32Local("have"),
    part: i32Local("part"),
  });

/**
 * `js.object.uint8-array-encode(typedArray, alphabet, omitPadding) -> text`: the bytes of the in-bounds Uint8Array as
 * lower-case hexadecimal digits (toHex, §23.3.7), or as base64 in the alphabet, three bytes four characters, a last
 * group of one or two bytes padded with `=` unless `omitPadding` (toBase64, §23.3.5).
 */
export function buildUint8ArrayEncodeDefinition(d: Uint8ArrayTextOperands): Definition {
  const table = encodingLocals(d);
  const L = table.at;
  /** The byte `delta` past `at`, where the view has one, else 0. */
  const byteAt = (delta: number): NeutralInstr[] => [
    get(L.have),
    i32(delta),
    { op: "i32.gt_u" },
    i32If(
      [
        get(L.view),
        slotOf(d, "data"),
        get(L.view),
        slotOf(d, "byteOffset"),
        get(L.at),
        { op: "i32.add" },
        i32(delta),
        { op: "i32.add" },
        { op: "sequence.get_unsigned", type: d.bytesTypeIdx },
      ],
      [i32(0)],
    ),
  ];
  const put = (char: NeutralInstr[]): NeutralInstr[] => [
    get(L.out),
    get(L.written),
    ...char,
    { op: "sequence.set", type: d.strings.nativeStrDataTypeIdx },
    ...increment(L.written),
  ];
  const part = (shift: number, mask: number, char: (local: number) => NeutralInstr[]): NeutralInstr[] => [
    ...shifted(L.bits, shift, mask),
    set(L.part),
    ...put(char(L.part)),
  ];
  const remaining: NeutralInstr[] = [get(L.count), get(L.at), { op: "i32.sub" }];
  /** The group's sextet `index` where it has a byte for it, else the padding. */
  const sextetOrPad = (index: number): NeutralInstr[] => [
    get(L.have),
    i32(index),
    { op: "i32.ge_u" },
    ifEmpty(part(18 - 6 * index, 63, sextetChar), [get(OMIT_PADDING), { op: "i32.eqz" }, ifEmpty(put([i32(PAD)]))]),
  ];
  const groups = (size: number, group: NeutralInstr[]): NeutralInstr[] =>
    whileLoopInstrs([
      get(L.at),
      get(L.count),
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      i32(size),
      ...remaining,
      i32(size),
      ...remaining,
      { op: "i32.lt_u" },
      { op: "select" },
      set(L.have),
      ...group,
      ...increment(L.at, size),
    ]);
  /** The characters' array: `chars` for each group of `bytes` bytes, a last partial group's included. */
  const allocated = (bytes: number, chars: number): NeutralInstr[] => [
    get(L.count),
    i32(bytes - 1),
    { op: "i32.add" },
    i32(bytes),
    { op: "i32.div_u" },
    i32(chars),
    { op: "i32.mul" },
    { op: "sequence.new_default", type: d.strings.nativeStrDataTypeIdx },
    set(L.out),
  ];
  const hex = groups(1, [...byteAt(0), set(L.bits), ...part(4, 15, nibbleChar), ...part(0, 15, nibbleChar)]);
  const base64 = groups(3, [
    ...byteAt(0),
    i32(16),
    { op: "i32.shl" },
    ...byteAt(1),
    i32(8),
    { op: "i32.shl" },
    { op: "i32.or" },
    ...byteAt(2),
    { op: "i32.or" },
    set(L.bits),
    ...part(18, 63, sextetChar),
    ...part(12, 63, sextetChar),
    ...sextetOrPad(2),
    ...sextetOrPad(3),
  ]);
  return {
    locals: table.locals,
    body: [
      ...carrierOf(d, 0),
      set(L.view),
      ...viewLength(d, [get(L.view)]),
      set(L.count),
      ...equals(ALPHABET, alphabet("hex")),
      ifEmpty([...allocated(1, 2), ...hex], [...allocated(3, 4), ...base64]),
      get(L.written),
      i32(0),
      get(L.out),
      { op: "object.non_null" },
      { op: "record.new", type: d.strings.nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
