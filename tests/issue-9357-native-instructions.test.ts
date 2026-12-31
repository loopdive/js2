// #9357: every number, vector and memory instruction gives the bits that V8 gives, as a native program and (#10170) as
// a module whose functions LLVM made.
import { describe, expect, it } from "vitest";
import { llvmTool, optimizeModule } from "../src/native/webassembly/optimize-module.js";
import { assemble, nativeProgram, writtenInV8 } from "./native-helpers.js";

type Type = "i32" | "i64" | "f32" | "f64" | "v128";
const SIZE = { i32: 4, i64: 8, f32: 4, f64: 8, v128: 16 } as const;

const I32 = ["0", "1", "-1", "2147483647", "-2147483648", "33", "-7", "305419896"];
const I64 = ["0", "1", "-1", "9223372036854775807", "-9223372036854775808", "65", "-7", "81985529216486895"];
const FLOATS = ["0", "-0", "1.5", "-2.5", "0.49999997", "inf", "-inf", "nan", "3e9", "-1e30", "7", "-7"];
const VECTORS = [
  "i32x4 0 0 0 0",
  "i32x4 -1 -1 -1 -1",
  "i8x16 0 1 2 3 127 -128 -1 8 9 10 11 200 13 14 31 16",
  "i16x8 32767 -32768 1 -1 255 256 1000 -1000",
  "i32x4 2147483647 -2147483648 70000 -70000",
  "i64x2 9223372036854775807 -9223372036854775808",
  "f32x4 1.5 -2.5 nan inf",
  "f32x4 -0 0 3e9 -1e30",
  "f64x2 -0 nan",
  "f64x2 1e300 -2.5",
];
const VALUES: Readonly<Record<Type, readonly string[]>> = {
  i32: I32.map((value) => `i32.const ${value}`),
  i64: I64.map((value) => `i64.const ${value}`),
  f32: FLOATS.map((value) => `f32.const ${value}`),
  f64: [...FLOATS, "4294967295.5", "-2147483648.9", "1e19"].map((value) => `f64.const ${value}`),
  v128: VECTORS.map((value) => `v128.const ${value}`),
};

interface Case {
  readonly name: string;
  readonly operands: readonly Type[];
  readonly result: Type;
  readonly immediate?: string;
  /** Leaves out operands that trap; other tests have those. */
  readonly fits?: (values: readonly string[]) => boolean;
}
const words = (text: string): string[] => text.split(" ");
const of = (names: string, prefix: string, operands: readonly Type[], result: Type): Case[] =>
  words(names).map((name) => ({ name: `${prefix}.${name}`, operands, result }));

const numberOf = (text: string): number => Number(words(text)[1]!.replace("inf", "Infinity"));
const NUMBERS: readonly Case[] = [
  ...(["i32", "i64"] as const).flatMap((type) => [
    ...of("eqz", type, [type], "i32"),
    ...of("eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u", type, [type, type], "i32"),
    ...of("clz ctz popcnt extend8_s extend16_s", type, [type], type),
    ...of("add sub mul and or xor shl shr_s shr_u rotl rotr", type, [type, type], type),
    ...of("div_s div_u rem_s rem_u", type, [type, type], type).map((entry) => ({
      ...entry,
      fits: ([a, b]: readonly string[]) =>
        !b!.endsWith(" 0") && !(b!.endsWith(" -1") && a === VALUES[type][4] && entry.name.endsWith("div_s")),
    })),
    ...(["f32", "f64"] as const).flatMap((float) => [
      ...of(`trunc_sat_${float}_s trunc_sat_${float}_u`, type, [float], type),
      ...of(`trunc_${float}_s trunc_${float}_u`, type, [float], type).map((entry) => ({
        ...entry,
        fits: ([a]: readonly string[]) => {
          const value = Math.trunc(numberOf(a!));
          const bits = type === "i32" ? 32 : 64;
          return entry.name.endsWith("_s")
            ? value >= -(2 ** (bits - 1)) && value < 2 ** (bits - 1)
            : value >= 0 && value < 2 ** bits;
        },
      })),
      ...of(`convert_${type}_s convert_${type}_u`, float, [type], float),
    ]),
  ]),
  ...(["f32", "f64"] as const).flatMap((type) => [
    ...of("eq ne lt gt le ge", type, [type, type], "i32"),
    ...of("abs neg ceil floor trunc nearest sqrt", type, [type], type),
    ...of("add sub mul div min max copysign", type, [type, type], type),
  ]),
  { name: "i64.extend32_s", operands: ["i64"], result: "i64" },
  { name: "i32.wrap_i64", operands: ["i64"], result: "i32" },
  { name: "i64.extend_i32_s", operands: ["i32"], result: "i64" },
  { name: "i64.extend_i32_u", operands: ["i32"], result: "i64" },
  { name: "f32.demote_f64", operands: ["f64"], result: "f32" },
  { name: "f64.promote_f32", operands: ["f32"], result: "f64" },
  { name: "i32.reinterpret_f32", operands: ["f32"], result: "i32" },
  { name: "i64.reinterpret_f64", operands: ["f64"], result: "i64" },
  { name: "f32.reinterpret_i32", operands: ["i32"], result: "f32" },
  { name: "f64.reinterpret_i64", operands: ["i64"], result: "f64" },
];

const V = "v128" as const;
const COMPARE = "eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u";
const lanes = (name: string, scalar: Type, last: number, reads: readonly string[]): Case[] => [
  { name: `${name}.splat`, operands: [scalar], result: V },
  ...[0, last].flatMap((lane) => [
    ...reads.map((read): Case => ({ name: `${name}.${read}`, operands: [V], result: scalar, immediate: `${lane}` })),
    { name: `${name}.replace_lane`, operands: [V, scalar], result: V, immediate: `${lane}` } as const,
  ]),
];
const extended = (wide: string, narrow: string): Case[] => [
  ...of(`extend_low_${narrow}_s extend_high_${narrow}_s extend_low_${narrow}_u extend_high_${narrow}_u`, wide, [V], V),
  ...of(
    `extmul_low_${narrow}_s extmul_high_${narrow}_s extmul_low_${narrow}_u extmul_high_${narrow}_u`,
    wide,
    [V, V],
    V,
  ),
];
const VECTOR_CASES: readonly Case[] = [
  ...lanes("i8x16", "i32", 15, ["extract_lane_s", "extract_lane_u"]),
  ...lanes("i16x8", "i32", 7, ["extract_lane_s", "extract_lane_u"]),
  ...lanes("i32x4", "i32", 3, ["extract_lane"]),
  ...lanes("i64x2", "i64", 1, ["extract_lane"]),
  ...lanes("f32x4", "f32", 3, ["extract_lane"]),
  ...lanes("f64x2", "f64", 1, ["extract_lane"]),
  ...["i8x16", "i16x8", "i32x4", "i64x2"].flatMap((shape) => [
    ...of("abs neg", shape, [V], V),
    ...of("all_true bitmask", shape, [V], "i32"),
    ...of("shl shr_s shr_u", shape, [V, "i32"], V),
    ...of(shape === "i8x16" ? "add sub" : "add sub mul", shape, [V, V], V),
    ...of(shape === "i64x2" ? "eq ne lt_s gt_s le_s ge_s" : COMPARE, shape, [V, V], V),
    ...(shape === "i64x2" ? [] : of("min_s min_u max_s max_u", shape, [V, V], V)),
  ]),
  ...["i8x16", "i16x8"].flatMap((shape) => of("add_sat_s add_sat_u sub_sat_s sub_sat_u avgr_u", shape, [V, V], V)),
  ...of("popcnt", "i8x16", [V], V),
  ...of("swizzle narrow_i16x8_s narrow_i16x8_u", "i8x16", [V, V], V),
  { name: "i8x16.shuffle", operands: [V, V], result: V, immediate: "0 17 2 19 4 21 6 23 31 30 29 28 3 3 3 16" },
  ...of("narrow_i32x4_s narrow_i32x4_u q15mulr_sat_s", "i16x8", [V, V], V),
  ...of("dot_i16x8_s", "i32x4", [V, V], V),
  ...of("extadd_pairwise_i8x16_s extadd_pairwise_i8x16_u", "i16x8", [V], V),
  ...of("extadd_pairwise_i16x8_s extadd_pairwise_i16x8_u", "i32x4", [V], V),
  ...extended("i16x8", "i8x16"),
  ...extended("i32x4", "i16x8"),
  ...extended("i64x2", "i32x4"),
  ...["f32x4", "f64x2"].flatMap((shape) => [
    ...of("abs neg sqrt ceil floor trunc nearest", shape, [V], V),
    ...of("add sub mul div min max pmin pmax eq ne lt gt le ge", shape, [V, V], V),
  ]),
  ...of("trunc_sat_f32x4_s trunc_sat_f32x4_u trunc_sat_f64x2_s_zero trunc_sat_f64x2_u_zero", "i32x4", [V], V),
  ...of("convert_i32x4_s convert_i32x4_u demote_f64x2_zero", "f32x4", [V], V),
  ...of("convert_low_i32x4_s convert_low_i32x4_u promote_low_f32x4", "f64x2", [V], V),
  ...of("not", "v128", [V], V),
  ...of("and andnot or xor", "v128", [V, V], V),
  ...of("any_true", "v128", [V], "i32"),
  { name: "v128.bitselect", operands: [V, V, V], result: V },
];

const FULL_LOADS = { i32: "i32.load", i64: "i64.load", f32: "f32.load", f64: "f64.load", v128: "v128.load" } as const;
const FLOAT_SHAPE = /^(f32x4|f64x2)\.(?!(eq|ne|lt|gt|le|ge)$)/;

/** The bytes in hexadecimal, with one pattern for everything that is not a number: which one an operation gives is open. */
function settled({ name, result }: Case, bytes: Buffer): string {
  const type = result === "v128" && !/splat|replace/.test(name) ? FLOAT_SHAPE.exec(name)?.[1]!.slice(0, 3) : result;
  const copy = Buffer.from(bytes);
  if (type === "f32")
    for (let at = 0; at < 16; at += 4) if (Number.isNaN(copy.readFloatLE(at))) copy.writeFloatLE(NaN, at);
  if (type === "f64")
    for (let at = 0; at < 16; at += 8) if (Number.isNaN(copy.readDoubleLE(at))) copy.writeDoubleLE(NaN, at);
  return copy.toString("hex");
}

const OPERANDS = 1024;
const RESULTS = 65536;
/** Runs every case with all its operands, which lie in memory so that no compiler knows them, and writes the results. */
function program(cases: readonly Case[]): { text: string; runs: { label: string; entry: Case }[] } {
  const places = new Map<string, number>();
  const stores: string[] = [];
  let free = OPERANDS;
  for (const type of Object.keys(VALUES) as Type[])
    for (const value of VALUES[type]) {
      places.set(value, free);
      stores.push(`(${type}.store (i32.const ${free}) (${value}))`);
      free += 16;
    }
  const runs: { label: string; entry: Case }[] = [];
  const functions: string[] = [];
  for (const entry of cases) {
    const lines: string[] = [];
    const several = entry.operands.length > 2 ? 4 : Infinity;
    const lists = entry.operands.reduce<string[][]>(
      (before, type) => before.flatMap((list) => VALUES[type].slice(0, several).map((value) => [...list, value])),
      [[]],
    );
    for (const values of lists) {
      if (entry.fits && !entry.fits(values)) continue;
      const loads = values.map((value, i) => `(${FULL_LOADS[entry.operands[i]!]} (i32.const ${places.get(value)}))`);
      const c = `(${entry.name} ${entry.immediate ?? ""} ${loads.join(" ")})`;
      lines.push(`(${entry.result}.store (i32.const ${RESULTS + 16 * runs.length}) ${c})`);
      runs.push({ entry, label: `${entry.name} ${entry.immediate ?? ""} (${values.join(") (")})` });
    }
    functions.push(`(func ${lines.join("\n")})`);
  }
  const pages = 2 + Math.ceil((16 * runs.length) / 65536);
  const text = `(module
    (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
    (memory (export "memory") ${pages})
    (type $case (func)) (table ${functions.length} funcref)
    (elem (i32.const 0) ${functions.map((_, i) => i + 1).join(" ")})
    ${functions.join("\n")}
    (func (export "_start")
      ${stores.join("\n")}
      ${
        /* Direct calls would become one block, for which LLVM takes minutes. */ functions
          .map((_, i) => `(call_indirect (type $case) (i32.const ${i}))`)
          .join(" ")
      }
      (i32.store (i32.const 0) (i32.const ${RESULTS})) (i32.store (i32.const 4) (i32.const ${16 * runs.length}))
      (loop $more
        (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))
        (i32.store (i32.const 0) (i32.add (i32.load (i32.const 0)) (i32.load (i32.const 8))))
        (i32.store (i32.const 4) (i32.sub (i32.load (i32.const 4)) (i32.load (i32.const 8))))
        (br_if $more (i32.load (i32.const 4))))))`;
  return { text, runs };
}

const OLD_PROCESSOR = process.arch === "x64" ? "x86-64-v2" : "generic";

/** The results in `written` that are others than V8 gives for `binary`. */
function wrong(runs: ReturnType<typeof program>["runs"], written: Buffer, binary: Uint8Array): string[] {
  const expected = writtenInV8(binary);
  expect(written.length).toBe(16 * runs.length);
  return runs.flatMap(({ label, entry }, i) => {
    const [mine, theirs] = [written, expected].map((bytes) => settled(entry, bytes.subarray(16 * i, 16 * i + 16)));
    return mine === theirs ? [] : [`${label}: ${mine} instead of ${theirs}`];
  });
}

describe("#9357: native instructions", { timeout: 120_000 }, () => {
  it.each([
    ["numbers", NUMBERS, "native"],
    ["vectors", VECTOR_CASES, "native"],
    ["numbers on an old processor", NUMBERS, OLD_PROCESSOR],
    ["vectors on an old processor", VECTOR_CASES, OLD_PROCESSOR],
  ])("%s", async (_, cases, cpu) => {
    const { text, runs } = program(cases);
    const binary = await assemble(text);
    const native = nativeProgram(binary, { cpu });
    const { stdout, stderr } = native.run();
    native.remove();
    expect(stderr).toBe("");
    expect(wrong(runs, stdout, binary)).toEqual([]);
  });

  // Older Xcode releases ship without the wasm32 target.
  let hasWasm = true;
  if (process.platform === "darwin") {
    try {
      llvmTool();
    } catch {
      hasWasm = false;
    }
  }
  it.skipIf(!hasWasm).each([
    ["numbers", NUMBERS],
    ["vectors", VECTOR_CASES],
  ])("%s in WebAssembly", async (_, cases) => {
    const { text, runs } = program(cases);
    const binary = await assemble(text);
    expect(wrong(runs, writtenInV8(optimizeModule(binary, "-O2")), binary)).toEqual([]);
  });
});
