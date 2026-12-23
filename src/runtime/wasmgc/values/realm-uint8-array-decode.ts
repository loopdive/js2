// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8332) The decoding of a String into a Uint8Array's bytes (ES2026), beside the TypedArrays' own bodies
 * (`realm-typed-array-bodies.ts`): FromBase64 and FromHex (§23.3.4, §23.3.6) as one decoding with two answers, the
 * length of its bytes or its error, and, writing them, the code units it read. No step runs the program's code, so it
 * is a loop over the string's code units; the caller has run every step that can (the receiver's and the string's
 * tests, the options' reads, the bounds test) and throws the SyntaxError.
 *
 * A decoding keeps the specification's order, which a maximum length and an error both observe: bytes are written
 * chunk by chunk, so those before an error stay written, and [[Read]] moves only past a whole chunk.
 */

import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { LAST_CHUNK_HANDLINGS, type LastChunkHandling } from "../../../shared/contracts/uint8-array-text.js";
import {
  f64Const as f64,
  equals,
  i32Const as i32,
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
  nibbleOf,
  sextetOf,
  translated,
  type Uint8ArrayTextOperands,
} from "./realm-uint8-array-alphabets.js";

const handling = (name: LastChunkHandling): number => LAST_CHUNK_HANDLINGS.indexOf(name);

/** The locals of a decoding, after its four parameters `(text, alphabet, lastChunkHandling, maxLength | into)`. */
const [TEXT, LAST_CHUNK, TARGET] = [0, 2, 3];
const decodingLocals = (d: Uint8ArrayTextOperands) =>
  localSlotTable(4, {
    flat: { name: "flat", type: { kind: "ref_null", typeIdx: d.strings.nativeStrTypeIdx } },
    view: carrierLocal(d, "view"),
    length: i32Local("length"),
    limit: i32Local("limit"),
    /** The next code unit, and the code units a whole chunk has been decoded from ([[Read]]). */
    index: i32Local("index"),
    read: i32Local("read"),
    written: i32Local("written"),
    /** The chunk's bits, its characters' count, and the character or the bits being read. */
    chunk: i32Local("chunk"),
    chunkLength: i32Local("chunkLength"),
    char: i32Local("char"),
  });
type DecodingLocals = ReturnType<typeof decodingLocals>["at"];

/** What a decoding answers, and what it does with a byte: {@link buildUint8ArrayDecodedLengthDefinition} counts. */
interface Decoding {
  readonly L: DecodingLocals;
  /** The maximum length (an i32), read once. */
  readonly limit: NeutralInstr[];
  /** The store of the byte `byte` pushes at the index `written`. */
  readonly store: (byte: NeutralInstr[]) => NeutralInstr[];
  /** The answers of a decoding that ends without an error, and with the SyntaxError: each returns. */
  readonly ended: NeutralInstr[];
  readonly failed: NeutralInstr[];
}

/** The code unit at the i32 `index` pushes. */
const unitAt = (d: Uint8ArrayTextOperands, L: DecodingLocals, index: NeutralInstr[]): NeutralInstr[] => [
  get(L.flat),
  { op: "record.get", type: d.strings.nativeStrTypeIdx, field: 2 },
  get(L.flat),
  { op: "record.get", type: d.strings.nativeStrTypeIdx, field: 1 },
  ...index,
  { op: "i32.add" },
  { op: "sequence.get_unsigned", type: d.strings.nativeStrDataTypeIdx },
];
const emit = ({ L, store }: Decoding, byte: NeutralInstr[]): NeutralInstr[] => [
  ...store(byte),
  ...increment(L.written),
];

/** FromHex (§23.3.6) from step 4: an odd length is the error before any byte, then two digits a byte. */
function hexDecoding(d: Uint8ArrayTextOperands, decoding: Decoding): NeutralInstr[] {
  const { L, ended, failed } = decoding;
  return [
    get(L.length),
    i32(1),
    { op: "i32.and" },
    ifEmpty(failed),
    ...whileLoopInstrs([
      get(L.read),
      get(L.length),
      { op: "i32.ge_u" },
      get(L.written),
      get(L.limit),
      { op: "i32.ge_u" },
      { op: "i32.or" },
      ifEmpty(ended),
      ...unitAt(d, L, [get(L.read)]),
      set(L.char),
      ...nibbleOf(L.char),
      set(L.chunk),
      ...unitAt(d, L, [get(L.read), i32(1), { op: "i32.add" }]),
      set(L.char),
      ...nibbleOf(L.char),
      set(L.char),
      get(L.chunk),
      get(L.char),
      { op: "i32.or" },
      i32(0),
      { op: "i32.lt_s" },
      ifEmpty(failed),
      ...emit(decoding, [get(L.chunk), i32(4), { op: "i32.shl" }, get(L.char), { op: "i32.or" }]),
      ...increment(L.read, 2),
    ]),
  ];
}

/** SkipAsciiWhitespace (§23.3.4.2) of `index`: past each TAB, LF, FF, CR and SPACE. */
const skipWhitespace = (d: Uint8ArrayTextOperands, L: DecodingLocals): NeutralInstr[] =>
  whileLoopInstrs([
    get(L.index),
    get(L.length),
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
    ...unitAt(d, L, [get(L.index)]),
    set(L.char),
    ...translated(
      L.char,
      [
        ["\t", 2, 0],
        ["\f", 2, 0],
        [" ", 1, 0],
      ],
      [i32(0)],
    ),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    ...increment(L.index),
  ]);

/**
 * DecodeBase64Chunk (§23.3.4.1) of a chunk of two or three characters: one or two bytes, the chunk's bits above its
 * last character's unused ones, which `strict` requires to be zero.
 */
function partialChunk(decoding: Decoding, strict: boolean): NeutralInstr[] {
  const { L, failed } = decoding;
  const bytes = (unused: number, count: number): NeutralInstr[] => [
    ...(strict ? [...shifted(L.chunk, 0, (1 << unused) - 1), ifEmpty(failed)] : []),
    ...Array.from({ length: count }, (_, at) =>
      emit(decoding, shifted(L.chunk, unused + 8 * (count - 1 - at), 255)),
    ).flat(),
  ];
  return [...equals(L.chunkLength, 2), ifEmpty(bytes(4, 1), bytes(2, 2))];
}

/** FromBase64 (§23.3.4) from step 3. */
function base64Decoding(d: Uint8ArrayTextOperands, decoding: Decoding): NeutralInstr[] {
  const { L, ended, failed } = decoding;
  const is = (name: LastChunkHandling): NeutralInstr[] => equals(LAST_CHUNK, handling(name));
  const atEnd: NeutralInstr[] = [get(L.index), get(L.length), { op: "i32.eq" }];
  const wholeRead: NeutralInstr[] = [get(L.length), set(L.read), ...ended];
  const remainingIs = (bytes: number, chunkLength: number): NeutralInstr[] => [
    get(L.limit),
    get(L.written),
    { op: "i32.sub" },
    i32(bytes),
    { op: "i32.eq" },
    ...equals(L.chunkLength, chunkLength),
    { op: "i32.and" },
  ];
  /** Step 10.b: the string ends inside a chunk, which only `loose` decodes, or after a whole one. */
  const end: NeutralInstr[] = [
    get(L.chunkLength),
    ifEmpty([
      ...is("stop-before-partial"),
      ifEmpty(ended),
      ...is("strict"),
      ...equals(L.chunkLength, 1),
      { op: "i32.or" },
      ifEmpty(failed),
      ...partialChunk(decoding, false),
    ]),
    ...wholeRead,
  ];
  /** Step 10.e: padding ends the string, after a chunk of two or three characters and nothing but whitespace. */
  const padding: NeutralInstr[] = [
    get(L.chunkLength),
    i32(2),
    { op: "i32.lt_u" },
    ifEmpty(failed),
    ...skipWhitespace(d, L),
    ...equals(L.chunkLength, 2),
    ifEmpty([
      ...atEnd,
      ifEmpty([...is("stop-before-partial"), ifEmpty(ended), ...failed]),
      ...unitAt(d, L, [get(L.index)]),
      i32(PAD),
      { op: "i32.eq" },
      ifEmpty([...increment(L.index), ...skipWhitespace(d, L)]),
    ]),
    ...atEnd,
    { op: "i32.eqz" },
    ifEmpty(failed),
    ...is("strict"),
    ifEmpty(partialChunk(decoding, true), partialChunk(decoding, false)),
    ...wholeRead,
  ];
  return [
    get(L.limit),
    { op: "i32.eqz" },
    ifEmpty(ended),
    ...whileLoopInstrs([
      ...skipWhitespace(d, L),
      ...atEnd,
      ifEmpty(end),
      ...unitAt(d, L, [get(L.index)]),
      set(L.char),
      ...increment(L.index),
      ...equals(L.char, PAD),
      ifEmpty(padding),
      ...sextetOf(L.char),
      set(L.char),
      get(L.char),
      i32(0),
      { op: "i32.lt_s" },
      ifEmpty(failed),
      // Step 10.i: the chunk's bytes would pass the maximum length, so it is left unread.
      ...remainingIs(1, 2),
      ...remainingIs(2, 3),
      { op: "i32.or" },
      ifEmpty(ended),
      get(L.chunk),
      i32(6),
      { op: "i32.shl" },
      get(L.char),
      { op: "i32.or" },
      set(L.chunk),
      ...increment(L.chunkLength),
      ...equals(L.chunkLength, 4),
      ifEmpty([
        ...[16, 8, 0].flatMap((shift) => emit(decoding, shifted(L.chunk, shift, 255))),
        i32(0),
        set(L.chunk),
        i32(0),
        set(L.chunkLength),
        get(L.index),
        set(L.read),
        get(L.written),
        get(L.limit),
        { op: "i32.eq" },
        ifEmpty(ended),
      ]),
    ]),
  ];
}

/** A decoding's body: the flattened string, the maximum length, then the alphabet's loop, which returns. */
function decodingBody(
  d: Uint8ArrayTextOperands,
  table: ReturnType<typeof decodingLocals>,
  decoding: Decoding,
  before: NeutralInstr[] = [],
): Definition {
  const L = table.at;
  return {
    locals: table.locals,
    body: [
      get(TEXT),
      { op: "value.to_object" },
      { op: "object.as", type: d.strings.anyStrTypeIdx },
      { op: "call", funcIdx: d.strings.flatten },
      set(L.flat),
      get(L.flat),
      { op: "record.get", type: d.strings.nativeStrTypeIdx, field: 0 },
      set(L.length),
      ...before,
      ...decoding.limit,
      set(L.limit),
      ...equals(ALPHABET, alphabet("hex")),
      ifEmpty(hexDecoding(d, decoding), base64Decoding(d, decoding)),
      { op: "unreachable" },
    ],
  };
}

/**
 * `js.object.uint8-array-decoded-length(text, alphabet, lastChunkHandling, maxLength) -> length`: the length of the
 * [[Bytes]] of FromBase64 or FromHex of the String `text` under the Number `maxLength` (+∞ for none), or -1 where its
 * [[Error]] is a SyntaxError.
 */
export function buildUint8ArrayDecodedLengthDefinition(d: Uint8ArrayTextOperands): Definition {
  const table = decodingLocals(d);
  return decodingBody(d, table, {
    L: table.at,
    limit: [get(TARGET), { op: "i32.trunc_sat_f64_s" }],
    store: () => [],
    ended: [get(table.at.written), { op: "f64.convert_i32_u" }, { op: "return" }],
    failed: [f64(-1), { op: "return" }],
  });
}

/**
 * `js.object.uint8-array-decode(text, alphabet, lastChunkHandling, into) -> read`: the same decoding with the length of
 * the in-bounds Uint8Array `into` as its maximum length, each byte written into it, those before an error too: its
 * [[Read]].
 */
export function buildUint8ArrayDecodeDefinition(d: Uint8ArrayTextOperands): Definition {
  const table = decodingLocals(d);
  const L = table.at;
  const read: NeutralInstr[] = [get(L.read), { op: "f64.convert_i32_u" }, { op: "return" }];
  return decodingBody(
    d,
    table,
    {
      L,
      limit: viewLength(d, [get(L.view)]),
      store: (byte) => [
        get(L.view),
        slotOf(d, "data"),
        get(L.view),
        slotOf(d, "byteOffset"),
        get(L.written),
        { op: "i32.add" },
        ...byte,
        { op: "sequence.set", type: d.bytesTypeIdx },
      ],
      ended: read,
      failed: read,
    },
    [...carrierOf(d, TARGET), set(L.view)],
  );
}
