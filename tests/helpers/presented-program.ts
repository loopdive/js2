// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect } from "vitest";
import type { PresentedIrProgram } from "../../src/compiler/ir-program-presentation.js";
import type { PreparedIrProgram } from "../../src/ir/prepared-program/program.js";

/** Every part `presented` carries is the one of `program`, not a copy or another program's. */
export function expectPresentedFrom(presented: PresentedIrProgram, program: PreparedIrProgram): void {
  const { inventory, units, derivedUnits, abi } = program;
  expect(Object.keys(presented).sort()).toEqual(["abi", "derivedUnits", "inventory", "units"]);
  expect(presented.inventory).toBe(inventory);
  expect(presented.units).toBe(units);
  expect(presented.derivedUnits).toBe(derivedUnits);
  expect(presented.abi).toBe(abi);
}
