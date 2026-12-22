// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import type { CarrierKind, LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

export const propertyReadError = (kind: CarrierKind, name: string) =>
  `Cannot read properties of ${kind} (reading '${name}')`;

/** (#8577) An access of `kind` whose key is an object or a function: V8 names it by a rendering the realm lacks. */
export const unnamedAccessError = (verb: "read" | "set", kind: CarrierKind) => `Cannot ${verb} properties of ${kind}`;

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

/** Called only in the nonordinary branch, so the common receiver reads neither message. */
export function callPropertyReadBase(
  b: Pick<ChainBuilders, "fresh" | "text">,
  receiver: IrValueId,
  name: string,
  target: IrFuncRef,
  result: IrValueId,
): IrInstr[] {
  const undefinedMessage = b.fresh();
  const nullMessage = b.fresh();
  return [
    b.text(propertyReadError("undefined", name), undefinedMessage),
    b.text(propertyReadError("null", name), nullMessage),
    { kind: "call", target, args: [receiver, undefinedMessage, nullMessage], result, resultType: CARRIER },
  ];
}
