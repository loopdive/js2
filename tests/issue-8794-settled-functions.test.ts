// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8794) The preparation cleans and verifies a function once, and again only where a later pass changed it. */
import { afterEach, expect, it, vi } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import type { IrFunction } from "../src/ir/nodes.js";
import * as dead from "../src/ir/passes/dead-code.js";
import { createGvnCounters } from "../src/ir/passes/gvn-core.js";
import * as inline from "../src/ir/passes/inline-small.js";
import { optimizePreparedIrProgramIr } from "../src/ir/prepared-program/program-middleend-ir.js";
import * as verifier from "../src/ir/verify.js";
import { asValueId } from "../src/ir/nodes.js";
import { duplicateFunction, identityFunction, producerInput } from "./helpers/typed-middleend-fixtures.js";

afterEach(() => vi.restoreAllMocks());

const controls = {
  gvnMode: "on",
  ownership: false,
  escape: false,
  verifyIntermediateAllocations: false,
  verifyDominanceNaive: false,
} as const;
const [kept, changed] = [identityFunction(0), identityFunction(1)];
/** `changed` as a pass between two rounds may leave it: with work for hygiene, under the same unit and signature. */
const withDeadCode = (fn: IrFunction): IrFunction => ({
  ...fn,
  valueCount: 2,
  blocks: [
    {
      ...fn.blocks[0]!,
      instrs: [{ ...duplicateFunction().blocks[0]!.instrs[0]!, rhs: asValueId(0), result: asValueId(1) } as never],
    },
  ],
});

/** The optimized functions, and how often hygiene and the verifier ran on each unit. */
function optimize(betweenRounds: (functions: readonly IrFunction[]) => readonly IrFunction[]) {
  vi.spyOn(inline, "inlineSmall").mockImplementation((module) => ({ functions: betweenRounds(module.functions) }));
  const cleaned = vi.spyOn(dead, "deadCode");
  const verified = vi.spyOn(verifier, "verifyIrFunction");
  const { ir } = optimizePreparedIrProgramIr(
    producerInput([kept, changed]),
    new AllocSiteRegistry(),
    controls,
    createGvnCounters(),
  );
  const runs = (calls: readonly (readonly [IrFunction, ...unknown[]])[]) =>
    [kept, changed].map(({ unitId }) => calls.filter(([fn]) => fn.unitId === unitId).length);
  return { functions: ir.functions, cleaned: runs(cleaned.mock.calls), verified: runs(verified.mock.calls) };
}

it("runs once over a function no later pass changes", () => {
  const { functions, cleaned, verified } = optimize((all) => all);
  expect(functions).toEqual([kept, changed]);
  expect(cleaned).toEqual([1, 1]);
  expect(verified).toEqual([1, 1]);
});

it("cleans and verifies a function again that a pass changed between two rounds", () => {
  const { functions, cleaned, verified } = optimize(([first, second]) => [first!, withDeadCode(second!)]);
  expect(functions[1]!.blocks[0]!.instrs).toEqual([]);
  expect(cleaned[0]).toBe(1);
  expect(cleaned[1]).toBeGreaterThan(1);
  expect(verified).toEqual([1, 2]);
});

it("refuses a function a pass broke between two rounds", () => {
  const broken = (fn: IrFunction): IrFunction => ({
    ...fn,
    blocks: [{ ...fn.blocks[0]!, terminator: { kind: "return", values: [asValueId(7)] } }],
  });
  expect(() => optimize(([first, second]) => [first!, broken(second!)])).toThrow(changed.unitId);
});
