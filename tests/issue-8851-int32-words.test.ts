// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8851) An int32 stays an i32 on its way to an operator that takes one, and its quotient by a constant is i32.div_s.
import { expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { forEachInstrDeep, irVal, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/nodes.js";
import { constantFold } from "../src/ir/passes/constant-fold.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { ProgramRanges } from "../src/ir/analysis/program-ranges.js";
import { narrowIntegers } from "../src/ir/passes/narrow-integers.js";
import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { requireProgram, sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";

const ids = createTestIrFunctionIdentityFactory("forward-int32-words");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

const narrowed = (fn: IrFunction): IrFunction => narrowIntegers([fn], new ProgramRanges([fn]))[0]!;

type Build = (b: IrFunctionBuilder, word: IrValueId, number: IrValueId) => IrValueId;
function functionOf(build: Build): IrFunction {
  const b = new IrFunctionBuilder(ids.next("f"), [F64]);
  const word = b.addParam("word", I32);
  const number = b.addParam("number", F64);
  b.openBlock();
  b.terminate({ kind: "return", values: [build(b, word, number)] });
  return b.finish();
}

/** The operations left of a function of an i32 and an f64 that returns what `build` makes of them. */
function operations(build: Build): string[] {
  const fn = functionOf(build);
  expect(verifyIrFunction(fn)).toEqual([]);
  const after = narrowed(fn);
  expect(verifyIrFunction(after)).toEqual([]);
  expect(narrowed(deadCode(after))).toEqual(deadCode(after));
  return opsOf(deadCode(after));
}
function opsOf(fn: IrFunction): string[] {
  const ops: string[] = [];
  const visit = (instr: IrInstr) => void ("op" in instr && ops.push(instr.op as string));
  for (const block of fn.blocks) for (const instr of block.instrs) forEachInstrDeep(instr, visit);
  return ops;
}
const f64 = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, F64);
const or0 = (b: IrFunctionBuilder, value: IrValueId) => b.emitBinary("js.bitor", value, f64(b, 0), F64);
const over = (b: IrFunctionBuilder, value: IrValueId, divisor: number) =>
  b.emitBinary("f64.div", value, f64(b, divisor), F64);

it("divides a widened i32, and the result of a bitwise operator, in i32", () => {
  expect(operations((b, word) => or0(b, over(b, b.emitUnary("f64.convert_i32_s", word, F64), 5)))).toEqual([
    "i32.div_s",
    "js.bitor",
  ]);
  expect(operations((b, _word, number) => or0(b, over(b, or0(b, number), 5)))).toEqual([
    "js.bitor",
    "i32.div_s",
    "js.bitor",
  ]);
});

it("keeps the f64 form for a consumer that needs it", () => {
  const ops = operations((b, _word, number) => {
    const quotient = over(b, or0(b, number), 5);
    return b.emitBinary("f64.add", or0(b, quotient), quotient, F64);
  });
  expect(ops).toEqual(["js.bitor", "f64.convert_i32_s", "f64.div", "i32.div_s", "js.bitor", "f64.add"]);
});

it("takes a truncated int32 as it is, in a nested buffer too", () => {
  const ops = operations((b, _word, number) => {
    const int = or0(b, number);
    const low = () => b.emitUnary("i32.trunc_sat_f64_s", int, I32);
    const chosen = b.emitIfElseValue(b.emitBinary("f64.lt", number, int, I32), low, low, I32);
    return b.emitUnary("f64.convert_i32_s", chosen, F64);
  });
  expect(ops).not.toContain("i32.trunc_sat_f64_s");
});

it("saturates a uint32 that is converted to an int32", () => {
  const ops = operations((b, _word, number) => {
    const unsigned = b.emitBinary("js.shr_u", number, f64(b, 0), F64);
    return b.emitUnary("f64.convert_i32_s", b.emitUnary("i32.trunc_sat_f64_s", unsigned, I32), F64);
  });
  // Selects the largest int32 where the word is negative.
  expect(ops).toEqual(["js.shr_u", "i32.lt_s", "f64.convert_i32_s"]);
});

it.each([1, 0, -1, -5, 0.5, 2.5, 2 ** 31, NaN, Infinity])("does not divide by %d in i32", (divisor) => {
  expect(operations((b, _word, number) => or0(b, over(b, or0(b, number), divisor)))).toContain("f64.div");
});

it("does not take a fraction, an unsigned word or the quotient of a quotient for an int32", () => {
  const unsigned = (b: IrFunctionBuilder, number: IrValueId) => b.emitBinary("js.shr_u", number, f64(b, 0), F64);
  expect(operations((b, _word, number) => or0(b, over(b, number, 5)))).toContain("f64.div");
  expect(operations((b, _word, number) => or0(b, over(b, unsigned(b, number), 5)))).toContain("f64.div");
  expect(operations((b, _word, number) => or0(b, over(b, over(b, or0(b, number), 5), 3)))).toEqual([
    "js.bitor",
    "f64.div",
    "f64.div",
    "js.bitor",
  ]);
});

it("leaves a function without int32 values alone", () => {
  const b = new IrFunctionBuilder(ids.next("plain"), [F64]);
  const x = b.addParam("x", F64);
  b.openBlock();
  b.terminate({ kind: "return", values: [over(b, x, 5)] });
  const fn = b.finish();
  expect(narrowed(fn)).toBe(fn);
});

it(
  "agrees with node on every sign, both int32 limits and the consumers of a quotient",
  () =>
    agreesWithNode(
      `var values = [0, 1, -1, 2, 4, 5, -4, -5, -6, 99, 146096, 146097, -146097, 2147483647, -2147483647, -2147483648,
  2147483648, 4294967295, 1e15, -1e15, 0.5, -0.5, NaN, Infinity];
var array = [];
for (var k = 0; k < 40; k++) array.push(k * k);
function divisions(v) {
  const x = v | 0, u = v >>> 0;
  const q = (x / 5) | 0;
  return [q, 1 / ((x / 2) | 0), (x / 1) | 0, (x / 0) | 0, (x / -1) | 0, (x / 2147483647) | 0, (x / 2147483648) | 0,
    (x / 2.5) | 0, (x / 5 / 3) | 0, (u / 5) | 0, (x / 7) >>> 0, (x / 7) >> 1, ~(x / 7), (x / 3) & (x / 9),
    (x / 5 + 0.5) | 0, x / 5, ((q / 10) | 0) * 10 - q, array[((x & 63) / 2) | 0], x ^ q, (x << 3) - x];
}
function digits(v) { var n = v | 0, s = 0; while (n > 0) { var q = (n / 10) | 0; s = s + n - q * 10; n = q; } return s; }
var out = values.map(function (v) { return divisions(v).join() + ":" + digits(v); }).join(";");`,
      true,
      runnerOptions(),
    ),
  600_000,
);

it("runs on a standalone program", () => {
  const divisions = (divisor: string) => {
    const source = `export function main(v: number): number { return ((v | 0) / ${divisor}) | 0; }`;
    const policy = { ...typedOptions.policy, numberBoundary: { box: "native", unbox: "native" } } as const;
    const options = { ...typedOptions, policy, runtimePolicies: [policy] };
    const program = requireProgram(prepareTypedIrProgram(sourcePacket({ "./entry.ts": source }).packet, options));
    return opsOf(program.ir.functions[0]!).filter((op) => op.includes("div"));
  };
  expect(divisions("5")).toEqual(["i32.div_s"]);
  expect(divisions("0.5")).toEqual(["f64.div"]);
});

it("folds a quotient by a constant of at least 2 only, as the pass emits it", () => {
  const folded = (divisor: number) =>
    opsOf(
      constantFold(
        functionOf((b) => {
          const [lhs, rhs] = [-7, divisor].map((value) => b.emitConst({ kind: "i32", value }, I32));
          return b.emitUnary("f64.convert_i32_s", b.emitBinary("i32.div_s", lhs!, rhs!, I32), F64);
        }),
      ),
    );
  expect(folded(2)).not.toContain("i32.div_s");
  for (const divisor of [0, -1]) expect(folded(divisor)).toContain("i32.div_s");
});
