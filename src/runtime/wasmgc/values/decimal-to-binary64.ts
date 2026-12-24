// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";

// A midpoint between two binary64 magnitudes is an integer times 2^-1075 at
// worst. Its normalized decimal expansion has at most 768 significant digits
// (a 54-bit significand times 5^1075). A longer decimal can only change a tie
// if one of its remaining digits is nonzero.
const retainedDigits = 800;
const limbBits = 24;
const limbBase = 1 << limbBits;
// The largest denominator is 10^(800+323) for a number above the underflow
// threshold. Normalization and the doubled rounding remainder need two extra bits.
const limbCapacity = 1 + Math.ceil(((retainedDigits + 324) * Math.log2(10) + 2) / limbBits);

const i32: ValType = { kind: "i32" };
const i64: ValType = { kind: "i64" };
const get = (index: number): PlainInstr => ({ op: "local.get", index });
const set = (index: number): PlainInstr => ({ op: "local.set", index });
const tee = (index: number): PlainInstr => ({ op: "local.tee", index });
const c = (value: number): PlainInstr => ({ op: "i32.const", value });
const wide = (value: bigint): PlainInstr => ({ op: "i64.const", value });
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const iff = (then: NeutralInstr[], otherwise?: NeutralInstr[]): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  ...(otherwise && { else: otherwise }),
});
const repeatWhile = (condition: NeutralInstr[], action: NeutralInstr[]): NeutralInstr => ({
  op: "block",
  blockType: { kind: "empty" },
  body: [
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [...condition, { op: "i32.eqz" }, { op: "br_if", depth: 1 }, ...action, { op: "br", depth: 0 }],
    },
  ],
});
const adjust = (index: number, amount: number): NeutralInstr[] => [
  get(index),
  c(amount),
  { op: "i32.add" },
  set(index),
];
const names = (type: ValType, labels: string[]): LocalDef[] => labels.map((name) => ({ name, type }));
interface Body {
  locals: LocalDef[];
  body: NeutralInstr[];
}
export interface DecimalBinary64Bindings {
  readonly limbs: number;
  readonly chars: number;
  readonly mulAdd: number;
  readonly compare: number;
  readonly subtract: number;
  readonly rounded: number;
}

// Buffers contain the used length at index 0 and little-endian base-2^24
// limbs at indices 1 through length. Zero has length zero.
function limbAccess(t: number) {
  const read = (a: number, index: NeutralInstr): NeutralInstr[] => [get(a), index, { op: "sequence.get", type: t }];
  const write = (a: number, index: NeutralInstr, val: NeutralInstr[]): NeutralInstr[] => [
    get(a),
    index,
    ...val,
    { op: "sequence.set", type: t },
  ];
  return { read, write, len: (a: number) => read(a, c(0)) };
}

/** magnitude = magnitude * small + carry, with small <= 128 and carry < small. */
export function decimalMulAdd(t: number): Body {
  const { read, write, len } = limbAccess(t);
  const a = 0,
    factor = 1,
    carry = 2,
    index = 3,
    length = 4,
    product = 5;
  return {
    locals: names(i32, ["index", "length", "product"]),
    body: [
      ...len(a),
      set(length),
      c(1),
      set(index),
      repeatWhile(
        [get(index), get(length), { op: "i32.le_u" }],
        [
          ...read(a, get(index)),
          get(factor),
          { op: "i32.mul" },
          get(carry),
          { op: "i32.add" },
          set(product),
          ...write(a, get(index), [get(product), c(limbBase - 1), { op: "i32.and" }]),
          get(product),
          c(limbBits),
          { op: "i32.shr_u" },
          set(carry),
          ...adjust(index, 1),
        ],
      ),
      get(carry),
      iff([...write(a, get(index), [get(carry)]), ...write(a, c(0), [get(index)])]),
    ],
  };
}

export function decimalCompare(t: number): Body {
  const { read, len } = limbAccess(t);
  const a = 0,
    b = 1,
    index = 2,
    difference = 3;
  return {
    locals: names(i32, ["index", "difference"]),
    body: [
      ...len(a),
      tee(index),
      ...len(b),
      { op: "i32.sub" },
      tee(difference),
      iff([get(difference), { op: "return" }]),
      repeatWhile(
        [get(index)],
        [
          ...read(a, get(index)),
          ...read(b, get(index)),
          { op: "i32.sub" },
          tee(difference),
          iff([get(difference), { op: "return" }]),
          ...adjust(index, -1),
        ],
      ),
      c(0),
    ],
  };
}

/** Subtract b from a, where a >= b. */
export function decimalSubtract(t: number): Body {
  const { read, write, len } = limbAccess(t);
  const a = 0,
    b = 1,
    index = 2,
    al = 3,
    bl = 4,
    borrow = 5,
    difference = 6;
  return {
    locals: names(i32, ["index", "length", "otherLength", "borrow", "difference"]),
    body: [
      ...len(a),
      set(al),
      ...len(b),
      set(bl),
      c(1),
      set(index),
      repeatWhile(
        [get(index), get(bl), { op: "i32.le_u" }, get(borrow), { op: "i32.or" }],
        [
          ...read(a, get(index)),
          get(borrow),
          { op: "i32.sub" },
          set(difference),
          get(index),
          get(bl),
          { op: "i32.le_u" },
          iff([get(difference), ...read(b, get(index)), { op: "i32.sub" }, set(difference)]),
          ...write(a, get(index), [get(difference), c(limbBase - 1), { op: "i32.and" }]),
          get(difference),
          c(0),
          { op: "i32.lt_s" },
          set(borrow),
          ...adjust(index, 1),
        ],
      ),
      repeatWhile([get(al)], [...read(a, get(al)), { op: "br_if", depth: 1 }, ...adjust(al, -1)]),
      ...write(a, c(0), [get(al)]),
    ],
  };
}

function bitLength(t: number, a: number): NeutralInstr[] {
  const { len } = limbAccess(t);
  return [
    ...len(a),
    c(1),
    { op: "i32.sub" },
    c(limbBits),
    { op: "i32.mul" },
    c(32),
    get(a),
    ...len(a),
    { op: "sequence.get", type: t },
    { op: "i32.clz" },
    { op: "i32.sub" },
    { op: "i32.add" },
  ];
}

/** Normalize numerator/denominator to [1,2), collect the exact significand
 * by long division, then use the exact remainder for one ties-to-even round. */
export function decimalRounded(d: DecimalBinary64Bindings): Body {
  const n = 0,
    den = 1,
    sticky = 2,
    e = 3,
    shifts = 4,
    chunk = 5,
    bitCount = 6,
    cmp = 7,
    shifted = 8,
    q = 9;
  const scale = (a: number, factor: NeutralInstr[]): NeutralInstr[] => [get(a), ...factor, c(0), call(d.mulAdd)];
  const compare: NeutralInstr[] = [get(n), get(den), call(d.compare)];
  return {
    locals: [
      ...names(i32, ["exponent", "shifts", "chunk", "bitCount", "comparison"]),
      { name: "shifted", type: { kind: "ref", typeIdx: d.limbs } },
      { name: "significand", type: i64 },
    ],
    body: [
      get(den),
      set(shifted),
      ...bitLength(d.limbs, n),
      ...bitLength(d.limbs, den),
      { op: "i32.sub" },
      tee(e),
      c(0),
      { op: "i32.lt_s" },
      iff([c(0), get(e), { op: "i32.sub" }, set(shifts), get(n), set(shifted)], [get(e), set(shifts)]),
      repeatWhile(
        [get(shifts)],
        [
          c(7),
          get(shifts),
          get(shifts),
          c(7),
          { op: "i32.gt_s" },
          { op: "select" },
          set(chunk),
          ...scale(shifted, [c(1), get(chunk), { op: "i32.shl" }]),
          get(shifts),
          get(chunk),
          { op: "i32.sub" },
          set(shifts),
        ],
      ),
      ...compare,
      c(0),
      { op: "i32.lt_s" },
      iff([...scale(n, [c(2)]), ...adjust(e, -1)]),
      get(e),
      c(-1075),
      { op: "i32.lt_s" },
      iff([wide(0n), { op: "return" }]),
      get(e),
      c(1023),
      { op: "i32.gt_s" },
      iff([wide(0x7ff0000000000000n), { op: "return" }]),
      get(e),
      c(-1075),
      { op: "i32.eq" },
      iff([
        ...compare,
        c(0),
        { op: "i32.gt_s" },
        get(sticky),
        { op: "i32.or" },
        { op: "i64.extend_i32_u" },
        { op: "return" },
      ]),
      c(53),
      get(e),
      c(1075),
      { op: "i32.add" },
      get(e),
      c(-1022),
      { op: "i32.ge_s" },
      { op: "select" },
      set(bitCount),
      repeatWhile(
        [get(bitCount)],
        [
          get(q),
          wide(1n),
          { op: "i64.shl" },
          set(q),
          ...compare,
          c(0),
          { op: "i32.ge_s" },
          iff([get(n), get(den), call(d.subtract), get(q), wide(1n), { op: "i64.or" }, set(q)]),
          ...scale(n, [c(2)]),
          ...adjust(bitCount, -1),
        ],
      ),
      ...compare,
      tee(cmp),
      c(0),
      { op: "i32.gt_s" },
      get(cmp),
      { op: "i32.eqz" },
      get(sticky),
      get(q),
      { op: "i32.wrap_i64" },
      c(1),
      { op: "i32.and" },
      { op: "i32.or" },
      { op: "i32.and" },
      { op: "i32.or" },
      iff([get(q), wide(1n), { op: "i64.add" }, set(q)]),
      get(e),
      c(-1022),
      { op: "i32.ge_s" },
      iff([
        get(e),
        c(1022),
        { op: "i32.add" },
        { op: "i64.extend_i32_u" },
        wide(52n),
        { op: "i64.shl" },
        get(q),
        { op: "i64.add" },
        set(q),
      ]),
      get(q),
    ],
  };
}

/** Input is already grammar-checked. Read UTF-16 directly from its validated
 * half-open span, preserving negative zero and ignoring no significant tail. */
export function decimalFromSpan(d: DecimalBinary64Bindings): Body {
  const data = 0,
    pos = 1,
    end = 2,
    negative = 3,
    fraction = 4,
    decimalPlaces = 5,
    digits = 6,
    retained = 7,
    sticky = 8,
    char = 9,
    expNeg = 10,
    power = 11,
    exponent = 12,
    order = 13,
    n = 14,
    den = 15,
    scaled = 16;
  const limbs: ValType = { kind: "ref", typeIdx: d.limbs };
  const peek: NeutralInstr[] = [get(data), get(pos), { op: "sequence.get_unsigned", type: d.chars }];
  const sign: NeutralInstr[] = [get(negative), { op: "i64.extend_i32_u" }, wide(63n), { op: "i64.shl" }];
  const result = (bits: NeutralInstr[]): NeutralInstr[] => [
    ...bits,
    ...sign,
    { op: "i64.or" },
    { op: "f64.reinterpret_i64" },
  ];
  const beforeEnd: NeutralInstr[] = [get(pos), get(end), { op: "i32.lt_u" }];
  const fresh = (a: number): NeutralInstr[] => [c(limbCapacity), { op: "sequence.new_default", type: d.limbs }, set(a)];
  const { write } = limbAccess(d.limbs);
  return {
    locals: [
      ...names(i32, [
        "negative",
        "fraction",
        "decimalPlaces",
        "digits",
        "retained",
        "sticky",
        "character",
        "negativeExponent",
        "power",
      ]),
      ...names(i64, ["exponent", "order"]),
      ...names(limbs, ["numerator", "denominator", "scaled"]),
    ],
    body: [
      ...peek,
      c(45),
      { op: "i32.eq" },
      tee(negative),
      iff(adjust(pos, 1)),
      ...fresh(n),
      repeatWhile(beforeEnd, [
        ...peek,
        tee(char),
        c(32),
        { op: "i32.or" },
        c(101),
        { op: "i32.eq" },
        { op: "br_if", depth: 1 },
        ...adjust(pos, 1),
        get(char),
        c(46),
        { op: "i32.eq" },
        iff(
          [c(1), set(fraction)],
          [
            get(decimalPlaces),
            get(fraction),
            { op: "i32.add" },
            set(decimalPlaces),
            get(char),
            c(48),
            { op: "i32.sub" },
            tee(char),
            get(digits),
            { op: "i32.or" },
            iff([
              ...adjust(digits, 1),
              get(retained),
              c(retainedDigits),
              { op: "i32.lt_u" },
              iff(
                [get(n), c(10), get(char), call(d.mulAdd), ...adjust(retained, 1)],
                [get(sticky), get(char), { op: "i32.eqz" }, { op: "i32.eqz" }, { op: "i32.or" }, set(sticky)],
              ),
            ]),
          ],
        ),
      ]),
      get(digits),
      { op: "i32.eqz" },
      iff([...result([wide(0n)]), { op: "return" }]),
      ...beforeEnd,
      iff([
        ...adjust(pos, 1),
        // parseFloat's prefix may end after the `e` (`1e`).
        ...beforeEnd,
        iff([
          ...peek,
          tee(char),
          c(45),
          { op: "i32.eq" },
          tee(expNeg),
          get(char),
          c(43),
          { op: "i32.eq" },
          { op: "i32.or" },
          iff(adjust(pos, 1)),
        ]),
        repeatWhile(beforeEnd, [
          get(exponent),
          wide(1n << 32n),
          { op: "i64.lt_u" },
          iff([
            get(exponent),
            wide(10n),
            { op: "i64.mul" },
            ...peek,
            c(48),
            { op: "i32.sub" },
            { op: "i64.extend_i32_u" },
            { op: "i64.add" },
            set(exponent),
          ]),
          ...adjust(pos, 1),
        ]),
        get(expNeg),
        iff([wide(0n), get(exponent), { op: "i64.sub" }, set(exponent)]),
      ]),
      get(exponent),
      get(digits),
      { op: "i64.extend_i32_u" },
      { op: "i64.add" },
      get(decimalPlaces),
      { op: "i64.extend_i32_u" },
      { op: "i64.sub" },
      wide(1n),
      { op: "i64.sub" },
      tee(order),
      wide(308n),
      { op: "i64.gt_s" },
      iff([...result([wide(0x7ff0000000000000n)]), { op: "return" }]),
      get(order),
      wide(-324n),
      { op: "i64.lt_s" },
      iff([...result([wide(0n)]), { op: "return" }]),
      get(n),
      set(scaled),
      ...fresh(den),
      ...write(den, c(0), [c(1)]),
      ...write(den, c(1), [c(1)]),
      get(order),
      { op: "i32.wrap_i64" },
      c(1),
      { op: "i32.add" },
      get(retained),
      { op: "i32.sub" },
      tee(power),
      c(0),
      { op: "i32.lt_s" },
      iff([c(0), get(power), { op: "i32.sub" }, set(power), get(den), set(scaled)]),
      repeatWhile([get(power)], [get(scaled), c(10), c(0), call(d.mulAdd), ...adjust(power, -1)]),
      ...result([get(n), get(den), get(sticky), call(d.rounded)]),
    ],
  };
}
