// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { TypeHandle } from "../../../wasm/model/instructions.js";
import {
  I32,
  add,
  and,
  between,
  c,
  get,
  gt,
  if_,
  mul,
  sel,
  set,
  sub,
  whileLoop,
  xor,
  type X,
} from "./regexp-pattern-compiler/dsl.js";

export const INDEXED_ALTERNATIVE_HEADER_WORDS = 3;
export const INDEXED_ALTERNATIVE_RECORD_WORDS = 3;
const BUCKET_HEADS = 64;
const MIN_ALTERNATIVES = 8;
const MAX_ALTERNATIVES = 128;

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

function bucket(length: X, start: X, unit: (index: X) => X): X {
  const boundary = sel(I32, length, add(mul(unit(start), c(17)), unit(sub(add(start, length), c(1)))), c(0));
  return and(xor(mul(length, c(31)), boundary), c(BUCKET_HEADS - 1));
}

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
  const linkIndex = add(add(get(base), c(BUCKET_HEADS)), get(ordinal));
  return if_(hasBuckets(get(count)), [
    ...set(base, indexedRecord(get(rawLength), get(count))),
    ...set(ordinal, get(count)),
    ...whileLoop("wordBucketInsert", gt(get(ordinal), c(0)), [
      ...set(ordinal, sub(get(ordinal), c(1))),
      ...set(record, indexedRecord(get(rawLength), get(ordinal))),
      ...set(start, add(c(INDEXED_ALTERNATIVE_HEADER_WORDS), word(get(record)))),
      ...set(length, word(add(get(record), c(1)))),
      ...set(head, add(get(base), bucket(get(length), get(start), word))),
      ...store(linkIndex, word(get(head))),
      ...store(get(head), add(get(ordinal), c(1))),
    ]),
  ]);
}

export function firstWordBucketAlternative(
  words: TypeHandle,
  stringData: TypeHandle,
  {
    program,
    base,
    data,
    offset,
    length,
  }: {
    readonly program: number;
    readonly base: number;
    readonly data: number;
    readonly offset: number;
    readonly length: number;
  },
): X {
  const unit = (index: X): X => [...get(data), ...index, { op: "sequence.get_unsigned", type: stringData }];
  const head = add(get(base), bucket(get(length), get(offset), unit));
  return sub(indexedProgramWord(words, program, head), c(1));
}

export function nextWordBucketAlternative(words: TypeHandle, program: number, base: number, ordinal: number): X {
  const link = add(add(get(base), c(BUCKET_HEADS)), get(ordinal));
  // Stored links are one-based; an empty link becomes -1.
  return sub(indexedProgramWord(words, program, link), c(1));
}
