// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { verifyEmissionSchedule } from "../../src/ir/analysis/emission-schedule-check.js";
import { NEVER, rowsOf } from "../../src/ir/analysis/emission-schedule.js";
import { asBlockId, type IrFunction, type IrInstr } from "../../src/ir/core/nodes.js";
import { readingOf } from "../../src/ir/packed/reading.js";
import { RowEffects } from "../../src/ir/packed/row-effects.js";
import { createTestIrFunctionIdentityFactory } from "./ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("forged-schedule");

/** A function with one block of `instrs`, which are as sound as a test needs them. */
export function functionOf(instrs: readonly IrInstr[]): IrFunction {
  return {
    ...identities.next("forged"),
    params: [],
    resultTypes: [],
    exported: false,
    valueCount: instrs.length,
    blocks: [
      {
        id: asBlockId(0),
        blockArgs: [],
        blockArgTypes: [],
        instrs,
        terminator: { kind: "return", values: [] },
      },
    ],
  };
}

/** What the check says of `instrs` if each runs at the index in `runsAt`; `NEVER` for one that does not. */
export function checkForged(instrs: readonly IrInstr[], runsAt: readonly number[]) {
  const packed = readingOf(functionOf(instrs));
  const schedule = { rows: rowsOf(packed, packed.blockFirst[0]!), runsAt: Int32Array.from(runsAt) };
  return verifyEmissionSchedule(packed, new RowEffects(packed), schedule);
}

export { NEVER };
