// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { verifyAllocProvenance } from "../src/ir/analysis/alloc-verification.js";
import { asBlockId, asValueId, irVal, type IrFunction, type IrType } from "../src/ir/nodes.js";
import { constantFold } from "../src/ir/passes/constant-fold.js";
import { PREPARED_NUMBER_TO_STRING } from "../src/ir/program/number-to-string-target.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("decimal-fold");
const text: IrType = { kind: "string" };
const number = irVal({ kind: "f64" });

function format(value: number | undefined): IrFunction {
  const source = asValueId(0);
  const result = asValueId(1);
  return {
    ...ids.next("format"),
    params: value === undefined ? [{ value: source, type: number }] : [],
    resultTypes: [text],
    exported: true,
    valueCount: 2,
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          ...(value === undefined
            ? []
            : [{ kind: "const" as const, result: source, resultType: number, value: { kind: "f64" as const, value } }]),
          { kind: "call", result, resultType: text, target: PREPARED_NUMBER_TO_STRING, args: [source] },
        ],
        terminator: { kind: "return", values: [result] },
      },
    ],
  };
}

it("folds the prepared formatter with a fresh string site and ECMAScript decimal spelling", () => {
  const registry = new AllocSiteRegistry();
  for (const [value, expected] of [
    [-0, "0"],
    [NaN, "NaN"],
    [-Infinity, "-Infinity"],
    [Infinity, "Infinity"],
    [1e-7, "1e-7"],
    [1e-6, "0.000001"],
    [1e21, "1e+21"],
    [Number.MIN_VALUE, "5e-324"],
    [0.1 + 0.2, "0.30000000000000004"],
  ] as const) {
    const folded = constantFold(format(value), registry);
    expect(folded.blocks[0]!.instrs[1]).toMatchObject({ kind: "string.const", value: expected, result: asValueId(1) });
    expect(verifyAllocProvenance(folded, registry)).toEqual([]);
    expect(constantFold(folded, registry)).toBe(folded);
  }
});

it("retains runtime formatting for unknown numbers", () => {
  const unknown = format(undefined);
  expect(constantFold(unknown, new AllocSiteRegistry())).toBe(unknown);
});
