// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9373: the checker of the IR and the lists of the experimental backends read what a number operator is from one table.
 */
import { describe, expect, it } from "vitest";
import {
  asBlockId,
  asValueId,
  irVal,
  verifyIrBackendLegality,
  verifyIrFunction,
  type IrFunction,
  type IrInstr,
} from "../src/ir/index.js";
import type { IrBinop, IrUnop } from "../src/ir/core/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

type Scalar = "i32" | "i64" | "f64";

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

describe("#9373: one row per number operator", () => {
  it.each<[IrBinop | IrUnop, Scalar[], Scalar]>([
    ["f64.add", ["f64", "f64"], "f64"],
    ["f64.lt", ["f64", "f64"], "i32"],
    ["i32.lt_u", ["i32", "i32"], "i32"],
    ["i64.mul", ["i64", "i64"], "i64"],
    ["i64.lt_u", ["i64", "i64"], "i32"],
    ["f64.sqrt", ["f64"], "f64"],
    ["i64.extend_i32_u", ["i32"], "i64"],
    ["i64.reinterpret_f64", ["f64"], "i64"],
  ])("%s takes %j and answers %s", (op, operands, result) => {
    expect(problems(op, operands, result)).toEqual([]);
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

  it.each<[IrUnop, Scalar, Scalar]>([
    ["f64.reinterpret_i64", "i64", "f64"],
    ["i64.reinterpret_f64", "f64", "i64"],
    ["i32.wrap_i64", "i64", "i32"],
    ["i64.extend_i32_s", "i32", "i64"],
    ["i64.extend_i32_u", "i32", "i64"],
  ])("refuses %s for porffor, whose emitter lacks it", (op, operand, result) => {
    const messages = verifyIrBackendLegality(functionOf(op, [operand], result), "porffor").map((e) => e.message);
    expect(messages.join()).toContain(`porffor backend does not support unary op '${op}'`);
  });

  it.each(["wasmgc", "linear"] as const)("lets every operator through for %s", (backend) => {
    expect(verifyIrBackendLegality(functionOf("i64.add", ["i64", "i64"], "i64"), backend)).toEqual([]);
  });
});
