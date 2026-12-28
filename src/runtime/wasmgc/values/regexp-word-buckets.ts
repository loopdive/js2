// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { TypeHandle } from "../../../wasm/model/instructions.js";
import {
  I32,
  add,
  and,
  between,
  block,
  br,
  brIf,
  c,
  geU,
  get,
  gt,
  if_,
  loop,
  lt,
  mul,
  ne,
  or,
  ret,
  sel,
  set,
  shl,
  shrU,
  sub,
  tee,
  whileLoop,
  type X,
} from "./regexp-pattern-compiler/dsl.js";

export const INDEXED_ALTERNATIVE_HEADER_WORDS = 3;
export const INDEXED_ALTERNATIVE_RECORD_WORDS = 3;
const BUCKET_BITS = 6;
const BUCKET_HEADS = 1 << BUCKET_BITS;
const MIN_ALTERNATIVES = 8;
const MAX_ALTERNATIVES = 1 << 7; // Seven ordinal bits in each trailer entry.

export const indexedRecord = (rawLength: X, ordinal: X): X =>
  add(add(c(INDEXED_ALTERNATIVE_HEADER_WORDS), rawLength), mul(ordinal, c(INDEXED_ALTERNATIVE_RECORD_WORDS)));

const hasBuckets = (count: X): X => between(count, MIN_ALTERNATIVES, MAX_ALTERNATIVES);

export const indexedBucketTrailerLength = (count: X): X =>
  sel(I32, hasBuckets(count), add(c(BUCKET_HEADS), count), c(0));

export const indexedProgramWord = (words: TypeHandle, program: number, index: X): X => [
  ...get(program),
  ...index,
  { op: "sequence.get", type: words },
];

// A zero trailer word denotes no candidate. Each populated word stores an
// exact nonzero length and two ASCII boundary units in its low three bytes,
// the zero-based record ordinal in seven bits, and a successor bit. Empty
// and longer subjects always use the complete FNV table instead.
// Unsigned (length - 1) <= 254 also excludes zero.
export const packedWordLength = (length: X): X => geU(c(254), sub(length, c(1)));
const key = (length: X, first: X, last: X): X => or(shl(length, c(16)), or(shl(first, c(8)), last));
const bucket = (packed: X): X => shrU(mul(packed, c(0x9e3779b1)), c(32 - BUCKET_BITS));

interface WordBucketBuildLocals {
  readonly program: number;
  readonly rawLength: number;
  readonly count: number;
  readonly base: number;
  readonly ordinal: number;
  readonly record: number;
  readonly start: number;
  readonly length: number;
  readonly head: number;
}

/** Populate the optional trailer in place. Reverse insertion leaves each chain in source order. */
export function writeIndexedWordBuckets(words: TypeHandle, slots: WordBucketBuildLocals): X {
  const { program, rawLength, count, base, ordinal, record, start, length, head } = slots;
  const word = (index: X): X => indexedProgramWord(words, program, index);
  const store = (index: X, value: X): X => [...get(program), ...index, ...value, { op: "sequence.set", type: words }];
  // Once the key is built, the record and source offsets are dead.
  const packed = record,
    previous = start;
  const linkIndex = add(add(get(base), c(BUCKET_HEADS)), get(ordinal));
  return if_(hasBuckets(get(count)), [
    ...set(base, indexedRecord(get(rawLength), get(count))),
    ...set(ordinal, get(count)),
    ...whileLoop("wordBucketInsert", gt(get(ordinal), c(0)), [
      ...set(ordinal, sub(get(ordinal), c(1))),
      ...set(record, indexedRecord(get(rawLength), get(ordinal))),
      ...set(length, word(add(get(record), c(1)))),
      ...if_(packedWordLength(get(length)), [
        ...set(start, add(c(INDEXED_ALTERNATIVE_HEADER_WORDS), word(get(record)))),
        ...set(packed, key(get(length), word(get(start)), word(sub(add(get(start), get(length)), c(1))))),
        ...set(head, add(get(base), bucket(get(packed)))),
        ...store(linkIndex, tee(previous, word(get(head)))),
        ...store(get(head), or(or(get(packed), shl(get(ordinal), c(24))), shl(ne(get(previous), c(0)), c(31)))),
      ]),
    ]),
  ]);
}

interface WordBucketScanLocals {
  readonly program: number;
  readonly base: number;
  readonly rawLength: number;
  readonly data: number;
  readonly offset: number;
  readonly length: number;
  readonly first: number;
  readonly last: number;
  readonly packed: number;
  readonly entry: number;
  readonly record: number;
  readonly start: number;
  readonly index: number;
}

/** Start with a single packed probe. Follow a link only when another entry
 * exists. After matching the endpoints, compare every interior unit
 * before exposing the alternative’s precomputed hash. */
export function scanWordBuckets(
  words: TypeHandle,
  stringData: TypeHandle,
  slots: WordBucketScanLocals,
  hit: (hash: X) => X,
): X {
  const { program, base, rawLength, data, offset, length, first, last, packed, entry, record, start, index } = slots;
  const word = (at: X): X => indexedProgramWord(words, program, at);
  const unit = (at: X): X => [...get(data), ...at, { op: "sequence.get_unsigned", type: stringData }];
  const ordinal = and(shrU(get(entry), c(24)), c(MAX_ALTERNATIVES - 1));
  const link = add(add(get(base), c(BUCKET_HEADS)), ordinal);
  return [
    ...set(first, unit(get(offset))),
    ...set(last, unit(sub(add(get(offset), get(length)), c(1)))),
    // The dynamic compiler admits ASCII alternatives only. Never truncate a
    // wider subject unit into a byte, even when its low bits would match.
    ...if_(geU(or(get(first), get(last)), c(128)), ret(c(0))),
    ...set(packed, key(get(length), get(first), get(last))),
    ...set(entry, word(add(get(base), bucket(get(packed))))),
    ...loop("wordCandidate", [
      ...block("differentWord", [
        ...brIf("differentWord", ne(and(get(entry), c(0xffffff)), get(packed))),
        ...set(record, indexedRecord(get(rawLength), ordinal)),
        ...if_(gt(get(length), c(2)), [
          ...set(start, add(c(INDEXED_ALTERNATIVE_HEADER_WORDS), word(get(record)))),
          ...set(index, sub(get(length), c(2))),
          ...loop("wordInterior", [
            ...brIf("differentWord", ne(word(add(get(start), get(index))), unit(add(get(offset), get(index))))),
            ...brIf("wordInterior", tee(index, sub(get(index), c(1)))),
          ]),
        ]),
        ...hit(word(add(get(record), c(2)))),
      ]),
      ...if_(lt(get(entry), c(0)), [...set(entry, word(link)), ...br("wordCandidate")]),
    ]),
    ...ret(c(0)),
  ];
}
