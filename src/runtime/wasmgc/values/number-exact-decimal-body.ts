// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeStringLayout } from "./string-layouts.js";
import { NUMBER_FORMAT_MODE } from "../../contracts/native-realm-catalog.js";

const CHUNK_BASE = 10_000;
// A 53-bit mantissa times 5^1074 has fewer than 768 decimal digits.
const CHUNK_CAP = 192;
// toFixed has at most 21 integer and 100 fractional digits. The leading
// scratch digit is reserved for a carry across the whole rounded prefix.
const PREFIX_CAP = 122;
// Room for the rounded prefix, sign, decimal point and scientific exponent.
const OUTPUT_CAP = 128;

const I32 = { kind: "i32" } as const;
const I64 = { kind: "i64" } as const;
const EMPTY = { kind: "empty" } as const;
const I32_RESULT = { kind: "val", type: I32 } as const;

const local = (index: number): PlainInstr => ({ op: "local.get", index });
const i32 = (value: number): PlainInstr => ({ op: "i32.const", value });
const i64 = (value: bigint): PlainInstr => ({ op: "i64.const", value });
const set = (index: number, ...value: NeutralInstr[]): NeutralInstr[] => [...value, { op: "local.set", index }];
const ifTrue = (test: NeutralInstr[], then: NeutralInstr[], otherwise?: NeutralInstr[]): NeutralInstr[] => [
  ...test,
  { op: "if", blockType: EMPTY, then, ...(otherwise ? { else: otherwise } : {}) },
];
const select = (whenTrue: NeutralInstr[], whenFalse: NeutralInstr[], test: NeutralInstr[]): NeutralInstr[] => [
  ...whenTrue,
  ...whenFalse,
  ...test,
  { op: "select" },
];
const whileTrue = (test: NeutralInstr[], body: NeutralInstr[]): NeutralInstr => ({
  op: "block",
  blockType: EMPTY,
  body: [
    {
      op: "loop",
      blockType: EMPTY,
      body: [...test, { op: "i32.eqz" }, { op: "br_if", depth: 1 }, ...body, { op: "br", depth: 0 }],
    },
  ],
});

const LOCAL_NAMES = [
  "bits",
  "mantissa",
  "scratch",
  "out",
  "exponent",
  "scale",
  "remaining",
  "factor",
  "step",
  "count",
  "position",
  "carry",
  "product",
  "high",
  "length",
  "point",
  "keep",
  "take",
  "index",
  "offset",
  "divisor",
  "prefixStart",
  "fraction",
  "pad",
  "written",
  "scientific",
  "decimalExponent",
] as const;
const LOCAL = Object.fromEntries(LOCAL_NAMES.map((name, i) => [name, i + 3])) as Record<
  (typeof LOCAL_NAMES)[number],
  number
>;
// `mode` is a NUMBER_FORMAT_MODE: nonzero where `digits` counts significant digits.
const [value, digits, mode] = [0, 1, 2];
const {
  bits,
  mantissa,
  scratch,
  out,
  exponent,
  scale,
  remaining,
  factor,
  step,
  count,
  position,
  carry,
  product,
  high,
  length,
  point,
  keep,
  take,
  index,
  offset,
  divisor,
  prefixStart,
  fraction,
  pad,
  written,
  scientific,
  decimalExponent,
} = LOCAL;

const inc = (i: number, amount = 1): NeutralInstr[] => set(i, local(i), i32(amount), { op: "i32.add" });

function arrayAccess(data: number) {
  const getAt = (array: number, ...indexCode: NeutralInstr[]): NeutralInstr[] => [
    local(array),
    ...indexCode,
    { op: "sequence.get_unsigned", type: data },
  ];
  const storeAt = (array: number, offsetCode: NeutralInstr[], code: NeutralInstr[]): NeutralInstr[] => [
    local(array),
    ...offsetCode,
    ...code,
    { op: "sequence.set", type: data },
  ];
  return { getAt, storeAt };
}

function expandExactDigits(data: number, { getAt, storeAt }: ReturnType<typeof arrayAccess>): NeutralInstr[] {
  const finiteParts: NeutralInstr[] = [
    ...set(bits, local(value), { op: "f64.abs" }, { op: "i64.reinterpret_f64" }),
    ...set(exponent, local(bits), i64(52n), { op: "i64.shr_u" }, { op: "i32.wrap_i64" }),
    ...set(mantissa, local(bits), i64((1n << 52n) - 1n), { op: "i64.and" }),
    ...ifTrue([local(exponent)], [...set(mantissa, local(mantissa), i64(1n << 52n), { op: "i64.or" })], inc(exponent)),
    ...inc(exponent, -1075),
    // Strip common factors of two, or assign zero an exponent of zero.
    ...ifTrue([local(mantissa), { op: "i64.eqz" }], set(exponent, i32(0)), [
      whileTrue(
        [
          local(exponent),
          i32(0),
          { op: "i32.lt_s" },
          local(mantissa),
          i64(1n),
          { op: "i64.and" },
          { op: "i64.eqz" },
          { op: "i32.and" },
        ],
        [...set(mantissa, local(mantissa), i64(1n), { op: "i64.shr_u" }), ...inc(exponent)],
      ),
    ]),
    ...set(
      remaining,
      ...select(
        [i32(0), local(exponent), { op: "i32.sub" }],
        [local(exponent)],
        [local(exponent), i32(0), { op: "i32.lt_s" }],
      ),
    ),
    ...set(scale, ...select([local(remaining)], [i32(0)], [local(exponent), i32(0), { op: "i32.lt_s" }])),
  ];

  const pushChunk = (number: NeutralInstr[]): NeutralInstr[] => [
    ...storeAt(scratch, [local(count)], number),
    ...inc(count),
  ];
  const exactChunks: NeutralInstr[] = [
    ...set(scratch, i32(CHUNK_CAP + PREFIX_CAP), { op: "sequence.new_default", type: data }),
    // Seed at least one decimal limb, including for zero.
    ...pushChunk([local(mantissa), i64(BigInt(CHUNK_BASE)), { op: "i64.rem_u" }, { op: "i32.wrap_i64" }]),
    ...set(mantissa, local(mantissa), i64(BigInt(CHUNK_BASE)), { op: "i64.div_u" }),
    whileTrue(
      [local(mantissa), { op: "i64.eqz" }, { op: "i32.eqz" }],
      [
        ...pushChunk([local(mantissa), i64(BigInt(CHUNK_BASE)), { op: "i64.rem_u" }, { op: "i32.wrap_i64" }]),
        ...set(mantissa, local(mantissa), i64(BigInt(CHUNK_BASE)), { op: "i64.div_u" }),
      ],
    ),
    whileTrue(
      [local(remaining)],
      [
        ...set(step, ...select([i32(8)], [i32(16)], [local(scale)])),
        ...ifTrue(
          [local(remaining), local(step), { op: "i32.lt_s" }],
          [...set(step, i32(1)), ...set(factor, ...select([i32(5)], [i32(2)], [local(scale)]))],
          set(factor, ...select([i32(390_625)], [i32(65_536)], [local(scale)])),
        ),
        ...set(remaining, local(remaining), local(step), { op: "i32.sub" }),
        ...set(position, i32(0)),
        ...set(carry, i32(0)),
        whileTrue(
          [local(position), local(count), { op: "i32.lt_s" }],
          [
            // product <= (base - 1) * factor + factor - 1 < 2^32.
            ...set(product, ...getAt(scratch, local(position)), local(factor), { op: "i32.mul" }, local(carry), {
              op: "i32.add",
            }),
            ...storeAt(scratch, [local(position)], [local(product), i32(CHUNK_BASE), { op: "i32.rem_u" }]),
            ...set(carry, local(product), i32(CHUNK_BASE), { op: "i32.div_u" }),
            ...inc(position),
          ],
        ),
        whileTrue(
          [local(carry)],
          [
            ...pushChunk([local(carry), i32(CHUNK_BASE), { op: "i32.rem_u" }]),
            ...set(carry, local(carry), i32(CHUNK_BASE), { op: "i32.div_u" }),
          ],
        ),
      ],
    ),
    ...set(high, ...getAt(scratch, local(count), i32(1), { op: "i32.sub" })),
    ...set(
      length,
      local(count),
      i32(1),
      { op: "i32.sub" },
      i32(4),
      { op: "i32.mul" },
      i32(1),
      { op: "i32.add" },
      local(high),
      i32(10),
      { op: "i32.ge_u" },
      { op: "i32.add" },
      local(high),
      i32(100),
      { op: "i32.ge_u" },
      { op: "i32.add" },
      local(high),
      i32(1000),
      { op: "i32.ge_u" },
      { op: "i32.add" },
    ),
    ...set(point, local(length), local(scale), { op: "i32.sub" }),
  ];

  return [...finiteParts, ...exactChunks];
}

/**
 * Format a finite binary64 value as fixed (places 0–100, |value| < 1e21),
 * significant (precision 1–100) or exponential (1–101 significant digits).
 * The caller handles NaN, infinity, and the ordinary decimal conversion cases.
 *
 * The exact value is M × 2^e. For negative e, the integer M × 5^(-e)
 * determines every decimal digit and -e determines the point. Scale that
 * integer in base 10,000, then round the required prefix from its first
 * discarded digit. Here exact halfway cases round toward larger magnitude.
 */
export function buildNumberExactDecimalBody({
  nativeStrTypeIdx,
  nativeStrDataTypeIdx: data,
}: Pick<NativeStringLayout, "nativeStrTypeIdx" | "nativeStrDataTypeIdx">): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  const buffer = { kind: "ref", typeIdx: data } as const satisfies ValType;
  const access = arrayAccess(data);
  const { getAt, storeAt } = access;
  const prefixIndex = (i: number): NeutralInstr[] => [i32(CHUNK_CAP), local(i), { op: "i32.add" }];
  const put = (...code: NeutralInstr[]): NeutralInstr[] => [...storeAt(out, [local(written)], code), ...inc(written)];
  const putDigit = (...code: NeutralInstr[]): NeutralInstr[] => put(...code, i32(48), { op: "i32.add" });

  const readDigit = (i: number): NeutralInstr[] => [
    local(i),
    local(length),
    { op: "i32.lt_u" },
    {
      op: "if",
      blockType: I32_RESULT,
      then: [
        ...set(offset, local(length), i32(1), { op: "i32.sub" }, local(i), { op: "i32.sub" }),
        ...set(
          divisor,
          ...select([i32(10)], [i32(1)], [local(offset), i32(1), { op: "i32.and" }]),
          ...select([i32(100)], [i32(1)], [local(offset), i32(2), { op: "i32.and" }]),
          { op: "i32.mul" },
        ),
        ...getAt(scratch, local(offset), i32(2), { op: "i32.shr_u" }),
        local(divisor),
        { op: "i32.div_u" },
        i32(10),
        { op: "i32.rem_u" },
      ],
      else: [i32(0)],
    },
  ];
  const round: NeutralInstr[] = [
    ...set(keep, ...select([local(digits)], [local(point), local(digits), { op: "i32.add" }], [local(mode)])),
    ...set(take, ...select([local(keep)], [i32(0)], [local(keep), i32(0), { op: "i32.ge_s" }])),
    ...set(index, i32(0)),
    ...set(position, i32(1)),
    whileTrue(
      [local(index), local(take), { op: "i32.lt_s" }],
      [...storeAt(scratch, prefixIndex(position), readDigit(index)), ...inc(position), ...inc(index)],
    ),
    // readDigit's unsigned comparison excludes negative precision offsets.
    ...ifTrue(
      [...readDigit(keep), i32(5), { op: "i32.ge_u" }],
      [
        ...set(position, local(take)),
        whileTrue(
          [...getAt(scratch, ...prefixIndex(position)), i32(9), { op: "i32.eq" }],
          [...storeAt(scratch, prefixIndex(position), [i32(0)]), ...inc(position, -1)],
        ),
        ...storeAt(scratch, prefixIndex(position), [
          ...getAt(scratch, ...prefixIndex(position)),
          i32(1),
          { op: "i32.add" },
        ]),
      ],
    ),
    ...set(prefixStart, ...getAt(scratch, i32(CHUNK_CAP)), { op: "i32.eqz" }),
    ...ifTrue([local(prefixStart), { op: "i32.eqz" }], [...ifTrue([local(mode)], inc(point), inc(take))]),
  ];

  const writePrefixDigit = (i: number): NeutralInstr[] => [
    ...set(position, local(prefixStart), local(i), { op: "i32.add" }),
    ...putDigit(...getAt(scratch, ...prefixIndex(position))),
  ];
  const writeScientific: NeutralInstr[] = [
    ...set(index, i32(0)),
    ...writePrefixDigit(index),
    ...inc(index),
    ...ifTrue([local(take), i32(1), { op: "i32.gt_s" }], put(i32(46))),
    whileTrue([local(index), local(take), { op: "i32.lt_s" }], [...writePrefixDigit(index), ...inc(index)]),
    ...put(i32(101)),
    ...ifTrue(
      [local(decimalExponent), i32(0), { op: "i32.lt_s" }],
      [...put(i32(45)), ...set(decimalExponent, i32(0), local(decimalExponent), { op: "i32.sub" })],
      put(i32(43)),
    ),
    ...ifTrue(
      [local(decimalExponent), i32(100), { op: "i32.ge_s" }],
      [...putDigit(local(decimalExponent), i32(100), { op: "i32.div_u" })],
    ),
    ...ifTrue(
      [local(decimalExponent), i32(10), { op: "i32.ge_s" }],
      [...putDigit(local(decimalExponent), i32(10), { op: "i32.div_u" }, i32(10), { op: "i32.rem_u" })],
    ),
    ...putDigit(local(decimalExponent), i32(10), { op: "i32.rem_u" }),
  ];
  const writeFixed: NeutralInstr[] = [
    ...set(fraction, ...select([local(digits), local(point), { op: "i32.sub" }], [local(digits)], [local(mode)])),
    // The string has at least one digit before the point.
    ...set(pad, local(take), local(fraction), { op: "i32.sub" }, i32(1), { op: "i32.sub" }),
    ...set(index, ...select([local(pad)], [i32(0)], [local(pad), i32(0), { op: "i32.lt_s" }])),
    whileTrue(
      [local(index), local(take), { op: "i32.lt_s" }],
      [
        ...ifTrue([local(index), local(take), local(fraction), { op: "i32.sub" }, { op: "i32.eq" }], put(i32(46))),
        ...ifTrue([local(index), i32(0), { op: "i32.lt_s" }], put(i32(48)), writePrefixDigit(index)),
        ...inc(index),
      ],
    ),
  ];
  return {
    locals: [
      { name: "bits", type: I64 },
      { name: "mantissa", type: I64 },
      { name: "scratch", type: buffer },
      { name: "out", type: buffer },
      ...LOCAL_NAMES.slice(4).map((name) => ({ name, type: I32 })),
    ],
    body: [
      ...expandExactDigits(data, access),
      ...round,
      ...set(out, i32(OUTPUT_CAP), { op: "sequence.new_default", type: data }),
      ...ifTrue([local(value), { op: "f64.const", value: 0 }, { op: "f64.lt" }], put(i32(45))),
      ...set(decimalExponent, local(point), i32(1), { op: "i32.sub" }),
      ...set(
        scientific,
        local(mode),
        i32(NUMBER_FORMAT_MODE.toExponential),
        { op: "i32.eq" },
        local(mode),
        i32(NUMBER_FORMAT_MODE.toPrecision),
        { op: "i32.eq" },
        local(decimalExponent),
        i32(-6),
        { op: "i32.lt_s" },
        local(decimalExponent),
        local(digits),
        { op: "i32.ge_s" },
        { op: "i32.or" },
        { op: "i32.and" },
        { op: "i32.or" },
      ),
      ...ifTrue([local(scientific)], writeScientific, writeFixed),
      local(written),
      i32(0),
      local(out),
      { op: "record.new", type: nativeStrTypeIdx },
      { op: "value.from_object" },
    ],
  };
}
