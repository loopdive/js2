// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9373: the checker of the IR reads what a number operator is from one table.
 */
import binaryen from "binaryen";
import { describe, expect, it } from "vitest";
import { asBlockId, asValueId, irVal, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { MACHINE_UNARY, type NumberKind as Scalar } from "../src/ir/core/machine-operators.js";
import type { IrBinop, IrUnop } from "../src/ir/core/nodes.js";
import { NUMBER_OPERATORS } from "../src/ir/core/number-operators.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9373");

/** A function whose parameters are the operands of one operator, and which returns its result. */
function functionOf(op: IrBinop | IrUnop, operands: readonly Scalar[], result: Scalar): IrFunction {
  const answer = { result: asValueId(operands.length), resultType: irVal({ kind: result }) };
  const instr =
    operands.length === 2
      ? { kind: "binary", op, lhs: asValueId(0), rhs: asValueId(1), ...answer }
      : { kind: "unary", op, rand: asValueId(0), ...answer };
  return {
    ...identities.next("oneOperator"),
    params: operands.map((kind, index) => ({
      value: asValueId(index),
      type: irVal({ kind }),
      name: `p${index}`,
    })),
    resultTypes: [answer.resultType],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [instr as IrInstr],
        terminator: { kind: "return", values: [answer.result] },
      },
    ],
    exported: false,
    valueCount: operands.length + 1,
  };
}

const problems = (...of: Parameters<typeof functionOf>): string[] =>
  verifyIrFunction(functionOf(...of)).map((error) => error.message);

const OPERATORS = Object.entries(NUMBER_OPERATORS).map(([op, row]) => ({ op: op as IrBinop | IrUnop, ...row }));

const UNARY =
  /^(f(32|64)\.(neg|abs|sqrt|floor|ceil|trunc|convert_.*|reinterpret_.*)|i32\.(eqz|trunc_.*|wrap_.*)|i64\.(reinterpret|trunc|extend)_.*|f64x2\.splat|ref\.is_null)$/;
const arity = (op: string): 1 | 2 => (op in MACHINE_UNARY || UNARY.test(op) ? 1 : 2);

/** Whether Wasm takes the operator with these types. */
function isWasm(op: string, operand: string, result: string): boolean {
  const operands = ["(local.get 0)", "(local.get 1)"].slice(0, arity(op)).join(" ");
  const module = binaryen.parseText(
    `(module (func (param ${operand} ${operand}) (result ${result}) (${op} ${operands})))`,
  );
  try {
    module.setFeatures(binaryen.Features.All);
    return module.validate() === 1;
  } finally {
    module.dispose();
  }
}

describe("#9373: one row per number operator", () => {
  it.each(OPERATORS.filter((row) => !row.word))("the types of $op are those of Wasm", ({ op, operand, result }) => {
    expect(isWasm(op, operand ?? "eqref", result!)).toBe(true);
  });

  it("names the i32 operation of each JS bitwise operator", () => {
    const words = OPERATORS.filter((row) => row.word).map(({ op, word }) => [op, word]);
    expect(Object.fromEntries(words)).toEqual({
      "js.bitand": "i32.and",
      "js.bitor": "i32.or",
      "js.bitxor": "i32.xor",
      "js.imul": "i32.mul",
      "js.shl": "i32.shl",
      "js.shr_s": "i32.shr_s",
      "js.shr_u": "i32.shr_u",
    });
  });

  it("names the operand and the result that are wrong", () => {
    expect(problems("i64.add", ["i64", "f64"], "i32")).toEqual([
      "i64.add rhs must be i64, got f64 (value 1)",
      "i64.add resultType must be i64, got i32",
    ]);
  });

  it.each<IrUnop>(["f64.abs", "f64.sqrt", "f64.floor", "f64.ceil", "f64.trunc"])(
    "%s has a rule, which it had not",
    (op) => {
      expect(problems(op, ["i32"], "f64")).toEqual([`${op} operand must be f64, got i32 (value 0)`]);
    },
  );

  it("leaves a bitwise operator its choice between f64 and i32", () => {
    expect(problems("js.bitor", ["i32", "f64"], "i32")).toEqual([]);
    expect(problems("js.bitor", ["f64", "f64"], "f64")).toEqual([]);
  });
});
