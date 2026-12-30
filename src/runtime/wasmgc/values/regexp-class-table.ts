// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { F_CLEN, F_CTAB, F_RP, ag, arrRef, as, defineRxFn, sg, ss, type RxEnv } from "./regexp-pattern-compiler/env.js";
import {
  I32,
  add,
  and,
  andThen,
  block,
  brIf,
  brk,
  c,
  call,
  eq,
  eqz,
  ge,
  geU,
  get,
  gt,
  if_,
  inc,
  le,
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
  xor,
  type Locals,
  type X,
} from "./regexp-pattern-compiler/dsl.js";

// The offset still points at [count, lo, hi, ...]. A previous ordinary
// entry can only end in a nonnegative bound or a zero count. The tag
// lets the same matcher take literal tables with no index at all.
export const ASCII_WORDS = 4;
const PREFIX = ASCII_WORDS + 1;
const TAG = -1;
const bitmapDelta = (unit: X) => sub(shrU(unit, c(5)), c(PREFIX));

export function indexedAsciiMatch(offset: number, unit: number, negated: number, word: (delta: X) => X): X {
  const valid = and(ge(get(offset), c(PREFIX)), geU(c(127), get(unit)));
  const bits = word(bitmapDelta(get(unit)));
  const member = and(shrU(bits, get(unit)), c(1));
  return if_(andThen(valid, eq(word(c(-1)), c(TAG))), ret(eq(member, eqz(get(negated)))));
}

/** Merge one unit or inclusive interval into four ASCII words, clipping at 127. */
export function asciiRange(E: RxEnv, L: Locals, table: number, start: X) {
  const lo = L.add("lo");
  const hi = L.add("hi");
  const index = L.add("index");
  const last = or(get(lo), c(31));
  // Wasm masks i32 shift counts to five bits. ~hi selects the number of bits above hi in this word.
  const high = sel(I32, ge(get(hi), last), c(-1), shrU(c(-1), xor(get(hi), c(-1))));
  const mask = and(shl(c(-1), get(lo)), high);
  const merge = (bits: X): X => [
    ...set(index, add(start, shrU(get(lo), c(5)))),
    ...as(E, get(table), get(index), or(ag(E, get(table), get(index)), bits)),
  ];
  return (low: X, upper?: X): X => {
    if (!upper) return if_(geU(c(127), tee(lo, low)), merge(shl(c(1), get(lo))));
    return [
      ...set(lo, low),
      ...set(hi, upper),
      ...whileLoop("words", and(le(get(lo), get(hi)), lt(get(lo), c(128))), [
        ...merge(mask),
        ...set(lo, add(last, c(1))),
      ]),
    ];
  };
}

// Class ranges arrive sorted and merged. The append-only destination starts zeroed.
function indexRanges(E: RxEnv, L: Locals, table: number, offset: number, end: number): X {
  const at = L.add("range");
  const low = L.add("low");
  const include = asciiRange(E, L, table, sub(get(offset), c(PREFIX)));
  return [
    ...as(E, get(table), sub(get(offset), c(1)), c(TAG)),
    ...set(at, add(get(offset), c(1))),
    ...whileLoop("pairs", lt(get(at), get(end)), [
      ...if_(ge(tee(low, ag(E, get(table), get(at))), c(128)), brk("pairs")),
      ...include(get(low), ag(E, get(table), add(get(at), c(1)))),
      ...inc(at, 2),
    ]),
  ];
}

// Reserve the first words of the temporary range pool for the most recent
// class in each bucket. The pool belongs to one pattern and is discarded
// after emission. Only indexed classes get a slot, so zero means empty.
export const CLASS_BUCKETS = 8;

function reuseClass(E: RxEnv, L: Locals, start: number, count: number, bucket: number): X {
  const offset = L.add("previous");
  const i = L.add("word");
  const size = mul(get(count), c(2));
  const pool = (delta: X) => ag(E, sg(E, F_RP), add(get(start), delta));
  const table = (delta: X) => ag(E, sg(E, F_CTAB), add(get(offset), delta));
  const hash = xor(xor(get(count), pool(c(0))), xor(pool(c(1)), pool(sub(size, c(1)))));
  // One bounded probe. Compare every endpoint before sharing the entry.
  // Negation and the choice of code units vs code points live in the opcode.
  return block("miss", [
    ...set(bucket, and(hash, c(CLASS_BUCKETS - 1))),
    ...set(offset, ag(E, sg(E, F_RP), get(bucket))),
    ...brIf("miss", eqz(get(offset))),
    ...brIf("miss", ne(table(c(0)), get(count))),
    ...whileLoop("compare", lt(get(i), size), [...brIf("miss", ne(pool(get(i)), table(add(get(i), c(1))))), ...inc(i)]),
    ...ret(get(offset)),
  ]);
}

/** Copy one normalized range set from the parser pool. The VM already
 * compares a single range directly, so index only larger sets. */
export function defineClassOffset(E: RxEnv): void {
  defineRxFn(E, "classOffset", [I32, I32], [I32], (L) => {
    const start = 1,
      count = 2;
    const table = L.add("classes", arrRef(E));
    const offset = L.add("offset");
    const end = L.add("end");
    const bucket = L.add("bucket");
    const indexed = gt(get(count), c(1));
    const size = mul(get(count), c(2));
    const ranges = add(get(offset), c(1));
    return [
      ...if_(indexed, reuseClass(E, L, start, count, bucket)),
      ...set(offset, add(sg(E, F_CLEN), sel(I32, indexed, c(PREFIX), c(0)))),
      ...set(end, add(ranges, size)),
      ...set(table, call(E.fn.grow, sg(E, F_CTAB), get(end))),
      ...ss(E, F_CTAB, get(table)),
      ...as(E, get(table), get(offset), get(count)),
      ...get(table),
      ...ranges,
      ...sg(E, F_RP),
      ...get(start),
      ...size,
      { op: "sequence.copy", to: E.arr, from: E.arr },
      ...if_(indexed, [...indexRanges(E, L, table, offset, end), ...as(E, sg(E, F_RP), get(bucket), get(offset))]),
      ...ss(E, F_CLEN, get(end)),
      ...get(offset),
    ];
  });
}
