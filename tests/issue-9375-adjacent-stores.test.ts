// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loweringTrace } from "../src/ir/lowering/lowering-trace.js";
import { SOURCE_POS } from "../src/wasm/model/instructions.js";
import { irModuleGlobalRef } from "../src/ir/abi-bindings.js";
import { adjacentStores } from "../src/ir/analysis/adjacent-stores.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { irBindingKey } from "../src/ir/declared-types.js";
import { verifyIrBackendLegality } from "../src/ir/backend/legality.js";
import { NeutralEmitter } from "../src/ir/backend/neutral-emitter.js";
import { lowerIrFunctionBody, wasmValueTypeConverter, type IrLowerResolver } from "../src/ir/lower.js";
import { asBlockId, asValueId, irVal, type IrBlock, type IrFunction, type IrInstr } from "../src/ir/nodes.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const ids = createTestIrFunctionIdentityFactory("issue-9375-adjacent-stores");
const i32 = irVal({ kind: "i32" });
const f64 = irVal({ kind: "f64" });
const first = { kind: "const", value: { kind: "f64", value: -0 }, result: asValueId(0), resultType: f64 } as const;
const second = { kind: "const", value: { kind: "i32", value: 1 }, result: asValueId(1), resultType: i32 } as const;
function store(id: number): Extract<IrInstr, { kind: "global.set" }> {
  return {
    kind: "global.set",
    target: irModuleGlobalRef(ids.sourceId, id, "same"),
    value: asValueId(id),
    result: null,
    resultType: null,
  };
}
function body(instrs: IrInstr[], terminator: IrBlock["terminator"] = { kind: "return", values: [] }): IrFunction {
  return {
    ...ids.next("init"),
    params: [],
    resultTypes: [],
    blocks: [{ id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator }],
    exported: false,
    valueCount: 2,
  };
}
function emit(fn: IrFunction) {
  const resolver: IrLowerResolver = {
    resolveFunc: () => 0,
    resolveGlobal: (ref) => (ref === fn.blocks[0]!.instrs.find((i) => i.kind === "global.set")?.target ? 4 : 7),
    resolveType: () => 0,
    internFuncType: () => 0,
  };
  return lowerIrFunctionBody(
    fn,
    resolver,
    new NeutralEmitter(resolver),
    wasmValueTypeConverter("wasmgc", resolver, fn.name),
  );
}
describe("#9375 placement after whole-program cleanup", () => {
  const validation = preparedValidationEnabled();
  beforeEach(() => setPreparedValidation(false));
  afterEach(() => setPreparedValidation(validation));
  it.each([
    body([]),
    {
      ...body([], { kind: "unreachable" }),
      params: [{ name: "x", type: f64, value: asValueId(0) }],
      resultTypes: [f64],
    },
    body([first, store(0), second, store(1)]),
  ])("matches the checked schedule including signature, locals and terminator %#", (fn) => {
    expect(adjacentStores(fn)).toBe(fn.blocks[0]!.instrs);
    const emitted = emit(fn);
    setPreparedValidation(true);
    expect(adjacentStores(fn)).toBeUndefined();
    expect(emit(fn)).toStrictEqual(emitted);
  });
  it("keeps the normal schedule for shared, reordered, sparse or ill-typed definitions", () => {
    for (const fn of [
      body([first, store(0), store(0)]),
      body([first, second, store(1), store(0)]),
      body([first, store(0), second, store(0)]),
      body([second, store(1)]),
      body([{ ...first, resultType: i32 }, store(0)]),
      body([first, store(0)], { kind: "return", values: [asValueId(0)] }),
      { ...body([first, store(0)]), valueCount: 0 },
    ])
      expect(adjacentStores(fn)).toBeUndefined();
  });
  it("retains the operand position and takes the store position where the operand has none", () => {
    const site = (column: number) => ({ file: "entry.js", line: 3, column });
    const fn = body(
      [{ ...first, site: site(6) }, { ...store(0), site: site(1) }, second, { ...store(1), site: site(11) }],
      { kind: "return", values: [], site: site(18) },
    );
    loweringTrace.record(
      () => {
        const current = emit(fn);
        expect(current.body.map((op) => op[SOURCE_POS]?.column)).toEqual([6, 1, 11, 11, 18]);
        setPreparedValidation(true);
        expect(emit(fn)).toStrictEqual(current);
      },
      { placesCode: true },
    );
  });
  it("excludes a second representation of the body from the adjacent-store proof", () => {
    const projected = { ...body([]), asyncRuntime: { states: [] } };
    expect(adjacentStores(projected)).toBeUndefined();
  });
  it("keeps declaration and coherence diagnostics for adjacent stores", () => {
    const target = irModuleGlobalRef(ids.sourceId, 0, "same");
    const declarations = { declaredGlobals: new Map([[irBindingKey(target.binding)!, i32]]) };
    const fn = body([first, store(0), second, { ...store(1), target }]);
    expect(adjacentStores(fn)).toBeDefined();
    const errors = verifyIrFunction(fn, undefined, declarations);
    expect(errors.some(({ message }) => message.includes("module-declared"))).toBe(true);
    expect(verifyIrFunction(fn).length).toBeGreaterThan(0);
    expect(verifyIrFunction(fn, undefined, declarations, { verifyDominanceNaive: true })).toStrictEqual(errors);
    setPreparedValidation(true);
    expect(verifyIrFunction(fn, undefined, declarations)).toStrictEqual(errors);
  });

  it("still rejects duplicate parameters and a misnumbered empty block", () => {
    const fn = body([], { kind: "unreachable" });
    const param = { name: "x", type: f64, value: asValueId(0) };
    const invalid = { ...fn, params: [param, param], blocks: [{ ...fn.blocks[0]!, id: asBlockId(1) }] };
    expect(adjacentStores(invalid)).toBeDefined();
    const errors = verifyIrFunction(invalid);
    expect(errors).toHaveLength(2);
    setPreparedValidation(true);
    expect(verifyIrFunction(invalid)).toStrictEqual(errors);
  });

  it("checks backend legality even for empty stubs", () => {
    const fn = { ...body([], { kind: "unreachable" }), resultTypes: [irVal({ kind: "externref" })] };
    const errors = verifyIrBackendLegality(fn, "linear");
    expect(errors.length).toBeGreaterThan(0);
    setPreparedValidation(true);
    expect(verifyIrBackendLegality(fn, "linear")).toStrictEqual(errors);
  });
});
