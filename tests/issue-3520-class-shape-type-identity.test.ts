// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  asBlockId,
  asValueId,
  classShapeEquals,
  irTypeEquals,
  type IrClassShape,
  type IrFunction,
  type IrType,
  type IrValueId,
} from "../src/ir/nodes.js";
import { createIrClassId, createIrSourceId } from "../src/ir/identity.js";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { irTypeKey } from "../src/ir/type-key.js";
import { monomorphize } from "../src/ir/passes/monomorphize.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-3520-class-shape-type-identity");
const F64: IrType = { kind: "val", val: { kind: "f64" } };

function valueId(value: number): IrValueId {
  return asValueId(value);
}

function sameLabelShape(sourceKey: string): IrClassShape {
  const sourceId = createIrSourceId({ kind: "source", order: 0, sourceKey });
  return {
    classId: createIrClassId({
      sourceId,
      lexicalOwnerId: null,
      declarationKind: "declaration",
      ordinal: 0,
    }),
    className: "Shared",
    fields: [{ name: "value", type: F64 }],
    methods: [],
    constructorParams: [],
  };
}

function identityCallee(): IrFunction {
  return {
    ...identities.next("identity"),
    params: [{ value: valueId(0), type: F64, name: "value" }],
    resultTypes: [F64],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [],
        terminator: { kind: "return", values: [valueId(0)] },
      },
    ],
    exported: false,
    valueCount: 1,
  };
}

function caller(name: string, callee: IrFunction, type: IrType): IrFunction {
  return {
    ...identities.next(name),
    params: [{ value: valueId(0), type, name: "value" }],
    resultTypes: [type],
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs: [
          {
            kind: "call",
            target: irUnitFuncRef(callee),
            args: [valueId(0)],
            result: valueId(1),
            resultType: type,
          },
        ],
        terminator: { kind: "return", values: [valueId(1)] },
      },
    ],
    exported: false,
    valueCount: 2,
  };
}

describe("#3520 source-qualified class-shape type identity", () => {
  it("keeps same-labelled source classes nominally distinct", () => {
    const first = sameLabelShape("@test/source-a.ts");
    const second = sameLabelShape("@test/source-b.ts");

    expect(first.classId).not.toBe(second.classId);
    expect(classShapeEquals(first, second)).toBe(false);
    expect(irTypeEquals({ kind: "class", shape: first }, { kind: "class", shape: second })).toBe(false);
    expect(irTypeKey({ kind: "class", shape: first })).not.toBe(irTypeKey({ kind: "class", shape: second }));
    expect(classShapeEquals(first, { ...first, className: "DiagnosticAlias" })).toBe(true);
    expect(irTypeKey({ kind: "class", shape: first })).toBe(
      irTypeKey({ kind: "class", shape: { ...first, className: "DiagnosticAlias" } }),
    );
  });

  it("forms separate monomorphization tuples for same-labelled source classes", () => {
    const firstType: IrType = { kind: "class", shape: sameLabelShape("@test/mono-a.ts") };
    const secondType: IrType = { kind: "class", shape: sameLabelShape("@test/mono-b.ts") };
    const callee = identityCallee();
    const result = monomorphize({
      functions: [callee, caller("from-a", callee, firstType), caller("from-b", callee, secondType)],
    });

    expect(result.cloneSignatures.size).toBe(1);
    expect([...result.cloneOrigins.values()]).toEqual([callee.unitId]);
  });
});
