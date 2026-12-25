// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The 128 bit instructions (prefix 0xfd) that take values only. A 128 bit value is a vector of bytes; every operation
// is a function of the library that reads it as the lanes it means.

import type { NumericType } from "./decode-module.js";
import { define, intrinsic, VECTOR } from "./llvm-library.js";
import type { Operation } from "./numeric-operations.js";

interface Shape {
  readonly name: string;
  readonly lane: string;
  readonly lanes: number;
  /** The type of the vector. */
  readonly type: string;
  /** The end of the name of LLVM's functions for it. */
  readonly suffix: string;
  /** The type of one lane as a value of its own. */
  readonly scalar: NumericType;
}
const shape = (name: string, lane: string, lanes: number, scalar: NumericType): Shape => ({
  name,
  lane,
  lanes,
  type: `<${lanes} x ${lane}>`,
  suffix: `v${lanes}${name.slice(0, name.indexOf("x"))}`,
  scalar,
});
const I8 = shape("i8x16", "i8", 16, "i32");
const I16 = shape("i16x8", "i16", 8, "i32");
const I32 = shape("i32x4", "i32", 4, "i32");
const I64 = shape("i64x2", "i64", 2, "i64");
const F32 = shape("f32x4", "float", 4, "f32");
const F64 = shape("f64x2", "double", 2, "f64");
const INTEGERS = [I8, I16, I32, I64];
const FLOATS = [F32, F64];

export const VECTOR_OPERATIONS = new Map<number, Operation>();
/** Lane instructions carry the lane's number behind the opcode. */
export const LANE_OPERATIONS = new Map<number, (lane: number) => Operation>();

const V = "v128" as const;
const LLVM = { i32: "i32", i64: "i64", f32: "float", f64: "double", v128: VECTOR } as const;

const add = (opcode: number, name: string, operands: readonly NumericType[], result: NumericType): void => {
  VECTOR_OPERATIONS.set(opcode, {
    operands,
    result,
    text: (...values) =>
      `call ${LLVM[result]} @${name}(${values.map((value, i) => `${LLVM[operands[i]!]} ${value}`).join(", ")})`,
  });
};

/** `body` calculates `%r` of the shape `to` from `%x`, `%y`, `%z`: the vectors read as the shape `from`. */
function vector(opcode: number, name: string, count: number, from: Shape, to: Shape, body: readonly string[]): void {
  const operands = Array.from({ length: count }, () => V);
  define(
    name,
    VECTOR,
    operands.map(() => VECTOR),
    [
      ...operands.map((_, i) => `%${"xyz"[i]} = bitcast ${VECTOR} %${"abc"[i]} to ${from.type}`),
      ...body,
      `%result = bitcast ${to.type} %r to ${VECTOR}`,
      `ret ${VECTOR} %result`,
    ],
  );
  add(opcode, name, operands, V);
}
const unary = (opcode: number, on: Shape, name: string, text: string): void =>
  vector(opcode, `${on.name}_${name}`, 1, on, on, [`%r = ${text}`]);
const binary = (opcode: number, on: Shape, name: string, text: string): void =>
  vector(opcode, `${on.name}_${name}`, 2, on, on, [`%r = ${text}`]);

/** The same value in every lane. */
const all = ({ lanes, lane }: Shape, value: string | number): string =>
  `<${Array.from({ length: lanes }, () => `${lane} ${value}`).join(", ")}>`;
const own1 = ({ type, suffix }: Shape, name: string, ...more: string[]): string =>
  intrinsic(`llvm.${name}.${suffix}`, type, `${type} %x`, ...more);
const own2 = ({ type, suffix }: Shape, name: string, first = "%x", second = "%y"): string =>
  intrinsic(`llvm.${name}.${suffix}`, type, `${type} ${first}`, `${type} ${second}`);
/** Lanes of `%x` and, counted on, of `%y`. */
const shuffle = ({ type }: Shape, picked: readonly number[], from = "%x", and = "%y"): string =>
  `shufflevector ${type} ${from}, ${type} ${and}, <${picked.length} x i32> <${picked.map((i) => `i32 ${i}`).join(", ")}>`;
const count = (length: number, of: (i: number) => number): number[] => Array.from({ length }, (_, i) => of(i));
/** Spreads `%b` over all lanes as `%all`. */
const spread = ({ type, lane, lanes }: Shape, value: string): string[] => [
  `%one = insertelement ${type} zeroinitializer, ${lane} ${value}, i32 0`,
  `%all = shufflevector ${type} %one, ${type} zeroinitializer, <${lanes} x i32> zeroinitializer`,
];

// Lanes

[...INTEGERS, ...FLOATS].forEach((on, i) => {
  const { name, lane, scalar, type } = on;
  const given = LLVM[scalar];
  const narrow = given === lane ? [] : [`%low = trunc ${given} %a to ${lane}`];
  const value = narrow.length ? "%low" : "%a";
  define(
    `${name}_splat`,
    VECTOR,
    [given],
    [...narrow, ...spread(on, value), `%r = bitcast ${type} %all to ${VECTOR}`, `ret ${VECTOR} %r`],
  );
  add(0x0f + i, `${name}_splat`, [scalar], V);
});
const laneCall = (opcode: number, name: string, operands: readonly NumericType[], result: NumericType): void => {
  LANE_OPERATIONS.set(opcode, (lane) => ({
    operands,
    result,
    text: (...values) =>
      `call ${LLVM[result]} @${name}(${[...values.map((value, i) => `${LLVM[operands[i]!]} ${value}`), `i32 ${lane}`].join(", ")})`,
  }));
};
const laneRead = (opcode: number, { name, type, lane, scalar }: Shape, extend?: "sext" | "zext"): void => {
  const result = LLVM[scalar];
  define(
    `${name}_extract_${extend ?? "lane"}`,
    result,
    [VECTOR, "i32"],
    [
      `%x = bitcast ${VECTOR} %a to ${type}`,
      `%r = extractelement ${type} %x, i32 %b`,
      ...(extend ? [`%wide = ${extend} ${lane} %r to ${result}`, `ret ${result} %wide`] : [`ret ${result} %r`]),
    ],
  );
  laneCall(opcode, `${name}_extract_${extend ?? "lane"}`, [V], scalar);
};
const laneWrite = (opcode: number, { name, type, lane, scalar }: Shape): void => {
  const given = LLVM[scalar];
  define(
    `${name}_replace_lane`,
    VECTOR,
    [VECTOR, given, "i32"],
    [
      `%x = bitcast ${VECTOR} %a to ${type}`,
      `%value = ${given === lane ? "bitcast" : "trunc"} ${given} %b to ${lane}`,
      `%changed = insertelement ${type} %x, ${lane} %value, i32 %c`,
      `%r = bitcast ${type} %changed to ${VECTOR}`,
      `ret ${VECTOR} %r`,
    ],
  );
  laneCall(opcode, `${name}_replace_lane`, [V, scalar], V);
};
[I8, I16].forEach((on, i) => {
  laneRead(0x15 + 3 * i, on, "sext");
  laneRead(0x16 + 3 * i, on, "zext");
  laneWrite(0x17 + 3 * i, on);
});
[I32, I64, F32, F64].forEach((on, i) => {
  laneRead(0x1b + 2 * i, on);
  laneWrite(0x1c + 2 * i, on);
});

// Comparisons: a lane of ones, or of zeros.

const compare = (opcode: number, on: Shape, instruction: string, condition: string): void => {
  const result = on.lane === "float" ? I32 : on.lane === "double" ? I64 : on;
  vector(opcode, `${on.name}_${condition}`, 2, on, result, [
    `%test = ${instruction} ${condition} ${on.type} %x, %y`,
    `%r = sext <${on.lanes} x i1> %test to ${result.type}`,
  ]);
};
[I8, I16, I32].forEach((on, i) =>
  ["eq", "ne", "slt", "ult", "sgt", "ugt", "sle", "ule", "sge", "uge"].forEach((condition, k) =>
    compare(0x23 + 10 * i + k, on, "icmp", condition),
  ),
);
["eq", "ne", "slt", "sgt", "sle", "sge"].forEach((condition, k) => compare(0xd6 + k, I64, "icmp", condition));
FLOATS.forEach((on, i) =>
  ["oeq", "une", "olt", "ogt", "ole", "oge"].forEach((condition, k) =>
    compare(0x41 + 6 * i + k, on, "fcmp", condition),
  ),
);

// All 128 bits

unary(0x4d, I64, "not", `xor ${I64.type} %x, ${all(I64, -1)}`);
["and", "", "or", "xor"].forEach((name, i) => {
  if (name) binary(0x4e + i, I64, name, `${name} ${I64.type} %x, %y`);
});
vector(0x4f, "v128_andnot", 2, I64, I64, [`%n = xor ${I64.type} %y, ${all(I64, -1)}`, `%r = and ${I64.type} %x, %n`]);
vector(0x52, "v128_bitselect", 3, I64, I64, [
  `%n = xor ${I64.type} %z, ${all(I64, -1)}`,
  `%first = and ${I64.type} %x, %z`,
  `%second = and ${I64.type} %y, %n`,
  `%r = or ${I64.type} %first, %second`,
]);
define(
  "v128_any_true",
  "i32",
  [VECTOR],
  [`%x = bitcast ${VECTOR} %a to i128`, "%test = icmp ne i128 %x, 0", "%r = zext i1 %test to i32", "ret i32 %r"],
);
add(0x53, "v128_any_true", [V], "i32");

// Integers

const bitmask = (name: string, { type, lanes }: Shape, test: string, result: string[]): void => {
  define(
    name,
    "i32",
    [VECTOR],
    [
      `%x = bitcast ${VECTOR} %a to ${type}`,
      `%test = icmp ${test} ${type} %x, zeroinitializer`,
      `%bits = bitcast <${lanes} x i1> %test to i${lanes}`,
      ...result,
      "ret i32 %r",
    ],
  );
};
INTEGERS.forEach((on, i) => {
  const { name, type, lanes, lane } = on;
  const base = 0x60 + 0x20 * i;
  unary(base, on, "abs", own1(on, "abs", "i1 false"));
  unary(base + 1, on, "neg", `sub ${type} zeroinitializer, %x`);
  bitmask(`${name}_all_true`, on, "eq", [`%none = icmp eq i${lanes} %bits, 0`, "%r = zext i1 %none to i32"]);
  add(base + 3, `${name}_all_true`, [V], "i32");
  bitmask(`${name}_bitmask`, on, "slt", [`%r = zext i${lanes} %bits to i32`]);
  add(base + 4, `${name}_bitmask`, [V], "i32");
  const width = Number(lane.slice(1));
  ["shl", "ashr", "lshr"].forEach((shift, k) => {
    const resize = width === 32 ? "bitcast" : width > 32 ? "zext" : "trunc";
    define(
      `${name}_${shift}`,
      VECTOR,
      [VECTOR, "i32"],
      [
        `%x = bitcast ${VECTOR} %a to ${type}`,
        `%masked = and i32 %b, ${width - 1}`,
        `%n = ${resize} i32 %masked to ${lane}`,
        ...spread(on, "%n"),
        `%shifted = ${shift} ${type} %x, %all`,
        `%r = bitcast ${type} %shifted to ${VECTOR}`,
        `ret ${VECTOR} %r`,
      ],
    );
    add(base + 0xb + k, `${name}_${shift}`, [V, "i32"], V);
  });
  binary(base + 0xe, on, "add", `add ${type} %x, %y`);
  binary(base + 0x11, on, "sub", `sub ${type} %x, %y`);
  if (on !== I8) binary(base + 0x15, on, "mul", `mul ${type} %x, %y`);
  if (on !== I64)
    ["smin", "umin", "smax", "umax"].forEach((order, k) => binary(base + 0x16 + k, on, order, own2(on, order)));
  if (on === I8 || on === I16) {
    const wide = `<${lanes} x i32>`;
    binary(base + 0xf, on, "sadd_sat", own2(on, "sadd.sat"));
    binary(base + 0x10, on, "uadd_sat", own2(on, "uadd.sat"));
    binary(base + 0x12, on, "ssub_sat", own2(on, "ssub.sat"));
    binary(base + 0x13, on, "usub_sat", own2(on, "usub.sat"));
    vector(base + 0x1b, `${name}_avgr_u`, 2, on, on, [
      `%p = zext ${type} %x to ${wide}`,
      `%q = zext ${type} %y to ${wide}`,
      `%sum = add ${wide} %p, %q`,
      `%more = add ${wide} %sum, ${all({ ...on, lane: "i32" }, 1)}`,
      `%half = lshr ${wide} %more, ${all({ ...on, lane: "i32" }, 1)}`,
      `%r = trunc ${wide} %half to ${type}`,
    ]);
  }
});
unary(0x62, I8, "popcnt", own1(I8, "ctpop"));

// Between widths
[I16, I32, I64].forEach((wide, i) => {
  const narrow = INTEGERS[i]!;
  const half = `<${wide.lanes} x ${narrow.lane}>`;
  const base = 0x20 * i;
  const low = count(wide.lanes, (k) => k);
  const high = count(wide.lanes, (k) => k + wide.lanes);
  (["sext", "zext"] as const).forEach((extend, s) => {
    [low, high].forEach((picked, h) => {
      const end = `${h ? "high" : "low"}_${extend}`;
      vector(0x87 + base + 2 * s + h, `${wide.name}_extend_${end}`, 1, narrow, wide, [
        `%part = ${shuffle(narrow, picked, "%x", "%x")}`,
        `%r = ${extend} ${half} %part to ${wide.type}`,
      ]);
      vector(0x9c + base + 2 * s + h, `${wide.name}_extmul_${end}`, 2, narrow, wide, [
        `%left = ${shuffle(narrow, picked, "%x", "%x")}`,
        `%right = ${shuffle(narrow, picked, "%y", "%y")}`,
        `%p = ${extend} ${half} %left to ${wide.type}`,
        `%q = ${extend} ${half} %right to ${wide.type}`,
        `%r = mul ${wide.type} %p, %q`,
      ]);
    });
    if (wide === I64) return;
    vector(0x7c + 2 * i + s, `${wide.name}_extadd_${extend}`, 1, narrow, wide, [
      `%even = ${shuffle(
        narrow,
        count(wide.lanes, (k) => 2 * k),
        "%x",
        "%x",
      )}`,
      `%odd = ${shuffle(
        narrow,
        count(wide.lanes, (k) => 2 * k + 1),
        "%x",
        "%x",
      )}`,
      `%p = ${extend} ${half} %even to ${wide.type}`,
      `%q = ${extend} ${half} %odd to ${wide.type}`,
      `%r = add ${wide.type} %p, %q`,
    ]);
    // The wide lanes are read as signed numbers in both cases; only the result's range differs.
    const bits = 8 * 2 ** i;
    const [least, most] = extend === "sext" ? [-(2 ** (bits - 1)), 2 ** (bits - 1) - 1] : [0, 2 ** bits - 1];
    const clamp = (from: string, to: string): string[] => [
      `%${to}0 = ${own2(wide, "smax", from, all(wide, least))}`,
      `%${to} = ${own2(wide, "smin", `%${to}0`, all(wide, most))}`,
    ];
    const both = `<${narrow.lanes} x ${wide.lane}>`;
    vector(0x65 + base + s, `${narrow.name}_narrow_${extend}`, 2, wide, narrow, [
      ...clamp("%x", "p"),
      ...clamp("%y", "q"),
      `%both = ${shuffle(
        wide,
        count(narrow.lanes, (k) => k),
        "%p",
        "%q",
      )}`,
      `%r = trunc ${both} %both to ${narrow.type}`,
    ]);
  });
});
const W32 = "<8 x i32>";
vector(0x82, "i16x8_q15mulr_sat_s", 2, I16, I16, [
  `%p = sext ${I16.type} %x to ${W32}`,
  `%q = sext ${I16.type} %y to ${W32}`,
  `%product = mul ${W32} %p, %q`,
  `%rounded = add ${W32} %product, ${all({ ...I16, lane: "i32" }, 0x4000)}`,
  `%high = ashr ${W32} %rounded, ${all({ ...I16, lane: "i32" }, 15)}`,
  `%fits = ${intrinsic("llvm.smin.v8i32", W32, `${W32} %high`, `${W32} ${all({ ...I16, lane: "i32" }, 32767)}`)}`,
  `%r = trunc ${W32} %fits to ${I16.type}`,
]);
vector(0xba, "i32x4_dot_i16x8_s", 2, I16, I32, [
  `%p = sext ${I16.type} %x to ${W32}`,
  `%q = sext ${I16.type} %y to ${W32}`,
  `%products = mul ${W32} %p, %q`,
  `%even = shufflevector ${W32} %products, ${W32} %products, <4 x i32> <i32 0, i32 2, i32 4, i32 6>`,
  `%odd = shufflevector ${W32} %products, ${W32} %products, <4 x i32> <i32 1, i32 3, i32 5, i32 7>`,
  `%r = add ${I32.type} %even, %odd`,
]);

// Floating point numbers

const ROUNDING = [
  ["ceil", 0x67, 0x74],
  ["floor", 0x68, 0x75],
  ["trunc", 0x69, 0x7a],
  ["rint", 0x6a, 0x94],
] as const;
FLOATS.forEach((on, i) => {
  const { name, type, lanes } = on;
  const base = 0xe0 + 0xc * i;
  const bits = on === F32 ? I32 : I64;
  for (const [rounding, ...opcodes] of ROUNDING) unary(opcodes[i]!, on, rounding, own1(on, rounding));
  unary(base, on, "abs", own1(on, "fabs"));
  unary(base + 1, on, "neg", `fneg ${type} %x`);
  unary(base + 3, on, "sqrt", own1(on, "sqrt"));
  ["fadd", "fsub", "fmul", "fdiv"].forEach((operation, k) =>
    binary(base + 4 + k, on, operation, `${operation} ${type} %x, %y`),
  );
  const pick = (test: string, first: string, second: string): string =>
    `select <${lanes} x i1> ${test}, ${type} ${first}, ${type} ${second}`;
  ["min", "max"].forEach((order, k) => {
    vector(base + 8 + k, `${name}_${order}`, 2, on, on, [
      `%sum = fadd ${type} %x, %y`,
      `%p = bitcast ${type} %x to ${bits.type}`,
      `%q = bitcast ${type} %y to ${bits.type}`,
      `%signs = ${k ? "and" : "or"} ${bits.type} %p, %q`,
      `%same = bitcast ${bits.type} %signs to ${type}`,
      `%equal = fcmp oeq ${type} %x, %y`,
      `%first = fcmp ${k ? "ogt" : "olt"} ${type} %x, %y`,
      `%unordered = fcmp uno ${type} %x, %y`,
      `%other = ${pick("%first", "%x", "%y")}`,
      `%ordered = ${pick("%equal", "%same", "%other")}`,
      `%r = ${pick("%unordered", "%sum", "%ordered")}`,
    ]);
    vector(base + 10 + k, `${name}_p${order}`, 2, on, on, [
      `%second = fcmp olt ${type} ${k ? "%x, %y" : "%y, %x"}`,
      `%r = ${pick("%second", "%y", "%x")}`,
    ]);
  });
});
const LOW = "<2 x i32> <i32 0, i32 1>";
const WITH_ZEROS = "<4 x i32> <i32 0, i32 1, i32 2, i32 3>";
vector(0x5e, "f32x4_demote_f64x2_zero", 1, F64, F32, [
  `%low = fptrunc ${F64.type} %x to <2 x float>`,
  `%r = shufflevector <2 x float> %low, <2 x float> zeroinitializer, ${WITH_ZEROS}`,
]);
vector(0x5f, "f64x2_promote_low_f32x4", 1, F32, F64, [
  `%low = shufflevector ${F32.type} %x, ${F32.type} %x, ${LOW}`,
  `%r = fpext <2 x float> %low to ${F64.type}`,
]);
(["s", "u"] as const).forEach((sign, s) => {
  vector(0xf8 + s, `i32x4_trunc_sat_f32x4_${sign}`, 1, F32, I32, [
    `%r = ${intrinsic(`llvm.fpto${sign}i.sat.v4i32.v4f32`, I32.type, `${F32.type} %x`)}`,
  ]);
  vector(0xfa + s, `f32x4_convert_i32x4_${sign}`, 1, I32, F32, [`%r = ${sign}itofp ${I32.type} %x to ${F32.type}`]);
  vector(0xfc + s, `i32x4_trunc_sat_f64x2_${sign}_zero`, 1, F64, I32, [
    `%low = ${intrinsic(`llvm.fpto${sign}i.sat.v2i32.v2f64`, "<2 x i32>", `${F64.type} %x`)}`,
    `%r = shufflevector <2 x i32> %low, <2 x i32> zeroinitializer, ${WITH_ZEROS}`,
  ]);
  vector(0xfe + s, `f64x2_convert_low_i32x4_${sign}`, 1, I32, F64, [
    `%low = shufflevector ${I32.type} %x, ${I32.type} %x, ${LOW}`,
    `%r = ${sign}itofp <2 x i32> %low to ${F64.type}`,
  ]);
});

// A lane number of 16 or more gives 0.
define(
  "i8x16_swizzle",
  VECTOR,
  [VECTOR, VECTOR],
  [
    `%inside = icmp ult ${VECTOR} %b, ${all(I8, 16)}`,
    `%at = and ${VECTOR} %b, ${all(I8, 15)}`,
    ...count(16, (i) => i).flatMap((i) => [
      `%at${i} = extractelement ${VECTOR} %at, i32 ${i}`,
      `%byte${i} = extractelement ${VECTOR} %a, i8 %at${i}`,
      `%to${i} = insertelement ${VECTOR} ${i ? `%to${i - 1}` : "zeroinitializer"}, i8 %byte${i}, i32 ${i}`,
    ]),
    `%r = select <16 x i1> %inside, ${VECTOR} %to15, ${VECTOR} zeroinitializer`,
    `ret ${VECTOR} %r`,
  ],
);
add(0x0e, "i8x16_swizzle", [V, V], V);

/** Instructions that read part of a vector: what lies in memory, and the operation of the library on it. */
export interface VectorLoad {
  readonly stored: string;
  readonly then?: { readonly extend: "sext" | "zext"; readonly to: string } | "splat" | "zero";
}
const extending = (stored: string, extend: "sext" | "zext", to: string): VectorLoad => ({
  stored,
  then: { extend, to },
});
export const VECTOR_LOADS: ReadonlyMap<number, VectorLoad> = new Map([
  [0x00, { stored: VECTOR }],
  [0x01, extending("<8 x i8>", "sext", I16.type)],
  [0x02, extending("<8 x i8>", "zext", I16.type)],
  [0x03, extending("<4 x i16>", "sext", I32.type)],
  [0x04, extending("<4 x i16>", "zext", I32.type)],
  [0x05, extending("<2 x i32>", "sext", I64.type)],
  [0x06, extending("<2 x i32>", "zext", I64.type)],
  [0x07, { stored: "i8", then: "splat" }],
  [0x08, { stored: "i16", then: "splat" }],
  [0x09, { stored: "i32", then: "splat" }],
  [0x0a, { stored: "i64", then: "splat" }],
  [0x5c, { stored: "i32", then: "zero" }],
  [0x5d, { stored: "i64", then: "zero" }],
]);
/** The shape behind the four widths of an instruction that loads or stores one lane. */
export const LANES_IN_MEMORY = INTEGERS;
