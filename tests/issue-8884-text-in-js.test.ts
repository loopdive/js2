// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8884) The texts of numbers with a digit count and of dates are written by library functions the compiler compiles
// itself, whose int32 numbers are words from one function to the next.
import { expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { forEachInstrDeep, irVal, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { forwardInt32Words } from "../src/ir/passes/forward-int32-words.js";
import { libraryWords } from "../src/ir/passes/library-words.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { lowerLibraryFunction } from "../src/ir/self-hosted-ir.js";
import { F64 as NUMBER, INT32 } from "../src/stdlib/library-function.js";
import { TEXT_DIGITS, TEXT_FOUR_DIGITS } from "../src/stdlib/text.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 600_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

const HASH = `
var h = 0;
function add(text) { for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) % 4294967291; }`;

it(
  "writes node's digits of the values where rounding, grouping or the limbs change",
  () =>
    agrees(`${HASH}
var values = [0, -0, 0.5, 1.5, 2.5, -0.5, -1.5, 0.05, 0.95, 9.5, 9.95, 99.95, 999.5, 1e-6, 1e-7, 1.005, 8.345, 9999, 10000,
  65535.5, 65536, 0.99999999, 99999999, 100000000, 9007199254740991, 9007199254740992, 9007199254740994, 1e20,
  999999999999999900000, 1e21, 1.7976931348623157e308, 5e-324, 2.2250738585072014e-308, -1e300];
var shown = [];
for (var k = 0; k < values.length; k++) {
  var x = values[k];
  shown.push(x.toFixed(2), x.toPrecision(3), x.toExponential(1));
  for (var d = 0; d <= 100; d += d < 24 ? 1 : 19) add(x.toFixed(d) + x.toExponential(d) + x.toPrecision(d + (d < 100 ? 1 : 0)));
}
var out = shown.join() + h;`),
  SLOW,
);

it(
  "agrees with node over doubles of every exponent",
  () =>
    agrees(`${HASH}
var seed = 1;
function next() { return (seed = (seed * 48271) % 2147483647); }
for (var e = -1074; e < 1024; e += 7) {
  var x = (next() * 4194304 + next()) * Math.pow(2, e < -1000 ? e : e - 52) * (e % 2 ? 1 : -1);
  if (Math.abs(x) === Infinity) continue;
  add(x.toFixed(next() % 101) + x.toPrecision(1 + next() % 100) + x.toExponential(next() % 101));
}
var out = String(h);`),
  SLOW,
);

it(
  "writes node's dates for every weekday, month and width of a year",
  () =>
    agrees(`${HASH}
var times = [0, -1, 951782400000, 8.64e15, -8.64e15, -62167219200000, -62167219200001, -62198755200000, -62198755200001,
  253402300799999, 253402300800000, 3093527980799999, 3093527980800000, -3217862419200001];
var shown = [String(new Date(NaN))];
for (var k = 0; k < times.length; k++) shown.push(new Date(times[k]).toString().slice(0, 40), new Date(times[k]).toISOString());
for (var t = -8.64e15; t <= 8.64e15; t += 9234567890123) add(new Date(t).toString().slice(0, 40) + new Date(t).toISOString());
var out = shown.join() + h;`),
  SLOW,
);

const ids = createTestIrFunctionIdentityFactory("library-words");
const F64 = irVal({ kind: "f64" });
const ALL_WORDS = { params: [true, true], result: true, callees: new Map() };

/** The operations left of `(a, b) -> number`, whose operands and result are words, after `build`. */
function operations(build: (b: IrFunctionBuilder, x: IrValueId, y: IrValueId) => IrValueId): string[] {
  const b = new IrFunctionBuilder(ids.next("f"), [F64]);
  const [x, y] = [b.addParam("x", F64), b.addParam("y", F64)];
  b.openBlock();
  b.terminate({ kind: "return", values: [build(b, x, y)] });
  const after = libraryWords(b.finish(), ALL_WORDS);
  expect(verifyIrFunction(after)).toEqual([]);
  expect([after.params.map(({ type }) => type), after.resultTypes]).toEqual([
    [irVal({ kind: "i32" }), irVal({ kind: "i32" })],
    [irVal({ kind: "i32" })],
  ]);
  return opsOf(deadCode(forwardInt32Words(after)));
}
function opsOf(fn: IrFunction): string[] {
  const ops: string[] = [];
  for (const block of fn.blocks)
    for (const root of block.instrs)
      forEachInstrDeep(root, (instr) => void ("op" in instr && ops.push(String(instr.op))));
  return ops;
}

it("computes the word of a sum of products in i32, and truncates any other number once", () => {
  expect(operations((b, x, y) => b.emitBinary("f64.add", b.emitBinary("f64.mul", x, y, F64), y, F64))).toEqual([
    "i32.mul",
    "i32.add",
  ]);
  expect(operations((b, x) => b.emitUnary("f64.floor", x, F64))).toEqual([
    "f64.convert_i32_s",
    "f64.floor",
    "i32.trunc_sat_f64_s",
  ]);
});

it("refuses an operator whose result is no int32", () => {
  expect(() => operations((b, x, y) => b.emitBinary("js.shr_u", x, y, F64))).toThrow(">>> answers no int32");
});

it("refuses one name for a function over numbers and one over words", () => {
  const source = "export function Test_next(x: number): number { return x + 1; }";
  const next = (type: typeof INT32 | typeof NUMBER) =>
    lowerLibraryFunction({ name: "Test_next", source, params: [type], result: type, callees: [] }, () => 0);
  next(NUMBER);
  expect(() => next(INT32)).toThrow("Test_next");
});

it.each([TEXT_DIGITS, TEXT_FOUR_DIGITS])("writes the digits of $name without a number in f64", (fn) => {
  const text = JSON.stringify(
    lowerLibraryFunction(
      fn,
      () => 0,
      () => 0,
    ),
  );
  expect(text).toContain('"i32.div_s"');
  expect(text).not.toContain("f64");
});
