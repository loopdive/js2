// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { asValueId, irVal, type IrInstr } from "../src/ir/nodes.js";
import { assertPreparedIrProgramPopulation } from "../src/ir/program-population.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { prepareTypedIrProgram } from "../src/ir/prepared-program/program-prepare-ir.js";
import * as producers from "../src/ir/prepared-program/runtime-program-producers.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { requireProgram, sourceInput, sourcePacket, typedOptions } from "./helpers/typed-program-fixtures.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  setPreparedValidation(checking);
  vi.restoreAllMocks();
});

it("prepares synchronous owners without allocating states and keeps the full checks in validation", () => {
  const prepare = vi.spyOn(producers, "prepareWholeProgramAsyncFunctions");
  const current = requireProgram(prepareWholeIrProgram(sourceInput()));
  expect(prepare).not.toHaveBeenCalled();
  setPreparedValidation(true);
  const reference = requireProgram(prepareWholeIrProgram(sourceInput()));
  expect(prepare).toHaveBeenCalledOnce();
  expect(current.ir).toStrictEqual(reference.ir);
  expect(current.abi.entries).toStrictEqual(reference.abi.entries);
});

function withArm(instr: IrInstr) {
  const { packet } = sourcePacket();
  const functions = packet.ir.functions.slice();
  const fn = functions[0]!;
  const arm: IrInstr = { kind: "if.stmt", cond: asValueId(0), then: [], else: [instr], result: null, resultType: null };
  const block = fn.blocks[0]!;
  functions[0] = { ...fn, blocks: [{ ...block, instrs: [...block.instrs, arm] }] };
  return { ...packet, ir: { ...packet.ir, functions } };
}

it("keeps the rejection of a nested await in a synchronous owner", () => {
  const input = withArm({
    kind: "await",
    operand: asValueId(0),
    result: asValueId(100),
    resultType: irVal({ kind: "f64" }),
  });
  const failed = prepareTypedIrProgram(input, { ...typedOptions, ownsFunctions: true });
  if (failed.kind !== "invariant") throw Error("expected invalid synchronous owner");
  expect(failed.detail).toContain("carries async semantics");
  setPreparedValidation(true);
  expect(prepareTypedIrProgram(input, { ...typedOptions, ownsFunctions: true })).toStrictEqual(failed);
});

it("checks current nested callees even when the inventory already proves the exact owner order", () => {
  const target = irUnitFuncRef(createTestIrFunctionIdentityFactory("absent").next("absent"));
  const packet = withArm({ kind: "call", target, args: [], result: null, resultType: null });
  const { terminalUnits } = packet.inventory;
  expect(packet.ir.functions.map((fn) => fn.unitId)).toEqual(terminalUnits.map((unit) => unit.id));
  const check = () => assertPreparedIrProgramPopulation(packet);
  expect(check).toThrow("references missing body");
  packet.ir.functions.reverse();
  expect(check).toThrow("references missing body");
  setPreparedValidation(true);
  expect(check).toThrow("references missing body");
});
