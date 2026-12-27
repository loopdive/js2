// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4523 — no instruction kind goes without a decision about its type rules. Every kind has a row (#10053), and one without
// a rule of its own is listed in `RowSaysAll` (`operation-verification.ts`): a new kind that has neither does not compile.
// This file has the run-time half, for a kind that the compiler did not see.

import { describe, expect, it } from "vitest";
import { asBlockId, asValueId, type IrFunction, type IrValueId } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const irIdentities = createTestIrFunctionIdentityFactory("issue-4523-type-rule-coverage");

/** A minimal valid one-block function whose only instr is a `const`. */
function constFunc(name: string): IrFunction {
  return {
    ...irIdentities.next(name),
    params: [],
    resultTypes: [],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "const",
            value: { kind: "i32", value: 1 },
            result: asValueId(0),
            resultType: { kind: "val", val: { kind: "i32" } },
          },
        ],
        terminator: { kind: "return", values: [] as IrValueId[] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

describe("#4523 a kind without a row", () => {
  it("an unknown kind is caught by the lookup in the instruction table (#4070)", () => {
    const func: IrFunction = {
      ...irIdentities.next("unmappedKind"),
      params: [],
      resultTypes: [],
      blocks: [
        {
          id: asBlockId(0),
          blockArgs: [],
          blockArgTypes: [],
          instrs: [{ kind: "not.a.real.kind", result: null, resultType: null } as never],
          terminator: { kind: "return", values: [] as IrValueId[] },
        },
      ],
      exported: false,
      valueCount: 0,
    };
    expect(() => verifyIrFunction(func)).toThrow(/no row for IR instruction kind not\.a\.real\.kind/);
  });

  it("a valid function has no errors", () => {
    expect(verifyIrFunction(constFunc("validNoop")).map((e) => e.message)).toEqual([]);
  });
});
