// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { asBlockId, asValueId, irVal, type IrFunction } from "../src/ir/nodes.js";
import { runTaggedUnions } from "../src/ir/passes/tagged-unions.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
const F64 = irVal({ kind: "f64" });

function invalidTaggedUnionFunction(identity: ReturnType<typeof createTestIrFunctionIdentityFactory>): IrFunction {
  return {
    ...identity.next("shared"),
    params: [{ value: asValueId(0), type: F64, name: "value" }],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "box",
            value: asValueId(0),
            toType: F64,
            result: asValueId(1),
            resultType: F64,
          },
        ],
        terminator: { kind: "return", values: [asValueId(1)] },
      },
    ],
    exported: false,
    valueCount: 2,
  };
}

describe("#3520 integration pass identity", () => {
  it("attributes same-labelled tagged-union failures to exact function units", () => {
    const identities = createTestIrFunctionIdentityFactory("issue-3520-integration-tagged-unions");
    const first = invalidTaggedUnionFunction(identities);
    const second = invalidTaggedUnionFunction(identities);

    const { errors } = runTaggedUnions({ functions: [first, second] });

    expect(errors).toHaveLength(2);
    expect(errors.map(({ unitId, func }) => ({ unitId, func }))).toEqual([
      { unitId: first.unitId, func: "shared" },
      { unitId: second.unitId, func: "shared" },
    ]);
  });
});
