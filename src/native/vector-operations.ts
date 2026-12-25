// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The 128 bit instructions (prefix 0xfd) that take values only. `v128` is a vector of bytes in C; every operation
// casts it to the lanes it means. Operations C has no operator for are written once per lane shape in `runtime.c`.

import type { NumericType } from "./decode-module.js";
import type { Operation } from "./numeric-operations.js";

interface Shape {
  readonly name: string;
  readonly unsigned: string;
  readonly signed: string;
  readonly scalar: NumericType;
}
const SHAPES: readonly Shape[] = [
  { name: "i8x16", unsigned: "u8x16", signed: "s8x16", scalar: "i32" },
  { name: "i16x8", unsigned: "u16x8", signed: "s16x8", scalar: "i32" },
  { name: "i32x4", unsigned: "u32x4", signed: "s32x4", scalar: "i32" },
  { name: "i64x2", unsigned: "u64x2", signed: "s64x2", scalar: "i64" },
  { name: "f32x4", unsigned: "f32x4", signed: "f32x4", scalar: "f32" },
  { name: "f64x2", unsigned: "f64x2", signed: "f64x2", scalar: "f64" },
];
const [I8, I16, I32, I64, F32, F64] = SHAPES as [Shape, Shape, Shape, Shape, Shape, Shape];

export const VECTOR_OPERATIONS = new Map<number, Operation>();
/** Lane instructions carry the lane's number behind the opcode. */
export const LANE_OPERATIONS = new Map<number, (lane: number) => Operation>();

const V = "v128" as const;
type Text = (...operands: string[]) => string;
const define = (opcode: number, operands: readonly NumericType[], result: NumericType, c: Text): void => {
  VECTOR_OPERATIONS.set(opcode, { operands, result, c });
};
const lanes =
  (type: string, operator: string): Text =>
  (a, b) =>
    `(v128)((${type})${a} ${operator} (${type})${b})`;
const named =
  (name: string): Text =>
  (...operands) =>
    `${name}(${operands.join(", ")})`;

define(0x0e, [V, V], V, named("i8x16_swizzle"));
SHAPES.forEach(({ name, scalar }, i) => define(0x0f + i, [scalar], V, named(`${name}_splat`)));

const laneRead = (opcode: number, type: string, scalar: NumericType): void => {
  const cast = scalar === "i32" ? "(u32)" : "";
  LANE_OPERATIONS.set(opcode, (lane) => ({
    operands: [V],
    result: scalar,
    c: (a) => `${cast}((${type})${a})[${lane}]`,
  }));
};
const laneWrite = (opcode: number, { name, scalar }: Shape): void => {
  const c =
    (lane: number): Text =>
    (a, b) =>
      `${name}_replace_lane(${a}, ${lane}, ${b})`;
  LANE_OPERATIONS.set(opcode, (lane) => ({ operands: [V, scalar], result: V, c: c(lane) }));
};
laneRead(0x15, "s8x16", "i32");
laneRead(0x16, "u8x16", "i32");
laneWrite(0x17, I8);
laneRead(0x18, "s16x8", "i32");
laneRead(0x19, "u16x8", "i32");
laneWrite(0x1a, I16);
[I32, I64, F32, F64].forEach((shape, i) => {
  laneRead(0x1b + 2 * i, shape.unsigned, shape.scalar);
  laneWrite(0x1c + 2 * i, shape);
});

[I8, I16, I32].forEach(({ unsigned, signed }, i) =>
  ["==", "!=", "<", "<", ">", ">", "<=", "<=", ">=", ">="].forEach((operator, k) =>
    define(0x23 + 10 * i + k, [V, V], V, lanes(k > 1 && k % 2 === 0 ? signed : unsigned, operator)),
  ),
);
[F32, F64].forEach(({ unsigned }, i) =>
  ["==", "!=", "<", ">", "<=", ">="].forEach((operator, k) =>
    define(0x41 + 6 * i + k, [V, V], V, lanes(unsigned, operator)),
  ),
);
["==", "!=", "<", ">", "<=", ">="].forEach((operator, k) => define(0xd6 + k, [V, V], V, lanes("s64x2", operator)));

define(0x4d, [V], V, (a) => `(~${a})`);
define(0x4e, [V, V], V, (a, b) => `(${a} & ${b})`);
define(0x4f, [V, V], V, (a, b) => `(${a} & ~${b})`);
define(0x50, [V, V], V, (a, b) => `(${a} | ${b})`);
define(0x51, [V, V], V, (a, b) => `(${a} ^ ${b})`);
define(0x52, [V, V, V], V, named("v128_bitselect"));
define(0x53, [V], "i32", named("v128_any_true"));

[I8, I16, I32, I64].forEach(({ name, unsigned }, i) => {
  const base = 0x60 + 0x20 * i;
  define(base, [V], V, named(`${name}_abs`));
  define(base + 1, [V], V, (a) => `(v128)(-(${unsigned})${a})`);
  define(base + 3, [V], "i32", named(`${name}_all_true`));
  define(base + 4, [V], "i32", named(`${name}_bitmask`));
  define(base + 0xb, [V, "i32"], V, named(`${name}_shl`));
  define(base + 0xc, [V, "i32"], V, named(`${name}_shr_s`));
  define(base + 0xd, [V, "i32"], V, named(`${name}_shr_u`));
  define(base + 0xe, [V, V], V, lanes(unsigned, "+"));
  define(base + 0x11, [V, V], V, lanes(unsigned, "-"));
  if (i > 0) define(base + 0x15, [V, V], V, lanes(unsigned, "*"));
  if (i < 3)
    ["min_s", "min_u", "max_s", "max_u"].forEach((operation, k) =>
      define(base + 0x16 + k, [V, V], V, named(`${name}_${operation}`)),
    );
});
[I8, I16].forEach(({ name }, i) =>
  ["add_sat_s", "add_sat_u", "sub_sat_s", "sub_sat_u"].forEach((operation, k) =>
    define(0x6f + 0x20 * i + k + (k > 1 ? 1 : 0), [V, V], V, named(`${name}_${operation}`)),
  ),
);
define(0x62, [V], V, named("i8x16_popcnt"));
["i8x16_narrow_i16x8", "i16x8_narrow_i32x4"].forEach((name, i) =>
  ["s", "u"].forEach((sign, k) => define(0x65 + 0x20 * i + k, [V, V], V, named(`${name}_${sign}`))),
);
["i16x8", "i32x4", "i64x2"].forEach((name, i) =>
  ["low_s", "high_s", "low_u", "high_u"].forEach((half, k) =>
    define(0x87 + 0x20 * i + k, [V], V, named(`${name}_extend_${half}`)),
  ),
);
[F32, F64].forEach(({ name, unsigned }, i) => {
  const base = 0xe0 + 0xc * i;
  define(base, [V], V, named(`${name}_abs`));
  define(base + 1, [V], V, (a) => `(v128)(-(${unsigned})${a})`);
  define(base + 3, [V], V, named(`${name}_sqrt`));
  ["+", "-", "*", "/"].forEach((operator, k) => define(base + 4 + k, [V, V], V, lanes(unsigned, operator)));
  ["min", "max", "pmin", "pmax"].forEach((operation, k) =>
    define(base + 8 + k, [V, V], V, named(`${name}_${operation}`)),
  );
});
define(0xfe, [V], V, named("f64x2_convert_low_s"));
define(0xff, [V], V, named("f64x2_convert_low_u"));
