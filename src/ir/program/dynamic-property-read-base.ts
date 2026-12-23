// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import { constantName } from "./dynamic-property-errors.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/** One function's use of the program's selector: its call target, and the record that the function called it. */
export function propertyReadBaseDemand(shared: LegalizationProgram["propertyReadBase"]) {
  let used = false;
  return {
    target:
      shared &&
      ((): IrFuncRef => {
        used = true;
        return shared.ref;
      }),
    record(legalized: IrFunction): void {
      if (used) shared!.usedBy.add(legalized);
    },
  };
}

/** The base of the read of the constant key `name` off a receiver that is no ordinary object. */
export function callPropertyReadBase(
  b: Pick<ChainBuilders, "fresh" | "text">,
  receiver: IrValueId,
  name: string,
  target: IrFuncRef,
  result: IrValueId,
): IrInstr[] {
  const key = constantName(b, name);
  return [...key.instrs, { kind: "call", target, args: [receiver, key.value], result, resultType: CARRIER }];
}
