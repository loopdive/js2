// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, beforeEach, expect, it } from "vitest";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { assertPreparedIrProgramPopulation } from "../src/ir/program-population.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { requireProgram, sourceInput, startupFiles } from "./helpers/typed-program-fixtures.js";

const checking = preparedValidationEnabled();
beforeEach(() => setPreparedValidation(false));
afterEach(() => setPreparedValidation(checking));

it("retains the original units without trusting later function lists", () => {
  const program = requireProgram(prepareWholeIrProgram(sourceInput()));
  const check = (functions: typeof program.ir.functions) =>
    assertPreparedIrProgramPopulation({ ...program, ir: { ...program.ir, functions } }, program.abi);
  const functions = program.ir.functions.slice();
  check(functions);
  check(functions);
  functions.push(functions[0]!);
  expect(() => check(functions)).toThrow("duplicated");
  functions.pop();
  functions.pop();
  expect(() => check(functions)).toThrow("missing body");
});

it("checks a mutable record again under a frozen inventory and list", () => {
  const program = requireProgram(prepareWholeIrProgram(sourceInput()));
  const source = { ...program.inventory.sources[0]! };
  const sources = Object.freeze([source, ...program.inventory.sources.slice(1)]);
  const inventory = Object.freeze({ ...program.inventory, sources });
  const check = () => assertPreparedIrProgramPopulation({ ...program, inventory });
  check();
  source.id = sources[1]!.id;
  expect(check).toThrow("duplicate source");
});

it("rejects a second declaration for a lifted body even if both entries are identical", () => {
  const program = requireProgram(
    prepareWholeIrProgram(
      sourceInput({
        "./entry.ts":
          "export function outer(seed: number): number { function add(value: number): number { return seed + value; } return add(3); }",
      }),
    ),
  );
  const unit = program.inventory.allUnits.find((u) => u.kind === "nested-function")!;
  const entry = program.abi.entries.find(
    ({ plan: { intent } }) => intent.kind === "callable" && intent.unitId === unit.id,
  )!;
  expect(entry).toBeDefined();
  const entries = program.abi.entries.slice();
  const check = () => assertPreparedIrProgramPopulation(program, { entries });
  check();
  entries.push(entry);
  expect(check).toThrow("exact declared source ABI");
  entries.pop();
  entries.splice(entries.indexOf(entry), 1);
  expect(check).toThrow("exact declared source ABI");
});

it("freezes newly issued signatures, positions and contracts through module aliases", () => {
  for (const files of [undefined, startupFiles]) {
    const program = requireProgram(prepareWholeIrProgram(sourceInput(files)));
    expect(program.abi.entries.length).toBeGreaterThan(0);
    for (const entry of program.abi.entries) {
      const { plan, contract } = entry;
      for (const row of [entry, plan, plan.order, plan.intent, contract]) expect(Object.isFrozen(row)).toBe(true);
      if (plan.intent.kind === "callable") {
        const sig = plan.intent.signature;
        for (const row of [sig, sig.params, sig.results]) expect(Object.isFrozen(row)).toBe(true);
      }
      if (contract.kind === "callable") {
        for (const row of [
          contract.params,
          contract.results,
          ...contract.params,
          ...contract.results,
          contract.ref,
          contract.ref.binding,
        ])
          expect(Object.isFrozen(row)).toBe(true);
      }
    }
  }
});
