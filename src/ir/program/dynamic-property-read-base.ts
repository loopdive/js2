// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import { typeErrorOf } from "./dynamic-realm-calls.js";
import { chainBuilders, knownKinds, type ChainBuilders } from "./dynamic-value-chains.js";
import { admittedKinds, holdsFamily, type CarrierKind, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

export const propertyReadError = (kind: CarrierKind, name: string) =>
  `Cannot read properties of ${kind} (reading '${name}')`;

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

/** One cold base selector for sites whose complete admitted kind set uses the same [[Get]]. */
export function buildSharedPropertyReadBase(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
): IrFunction {
  const receiver = fn.params[0]!.value;
  const undefinedMessage = fn.params[1]!.value;
  const nullMessage = fn.params[2]!.value;
  const admitted = admittedKinds(program);
  const known = knownKinds(fn, irValueTypes(fn), new Map(), admitted);
  const b = { ...chainBuilders(fn, allocations, known, admitted, () => undefined), carrier: CARRIER };
  const prototypes = {
    root: holdsFamily(program, "object"),
    objects: program.objects,
  };
  const result = b.fresh();
  const site = carried(receiver, result);
  const arm = (kind: CarrierKind, value: IrValueId): IrInstr[] => {
    if (kind === "object" || kind === "function") return [carried(receiver, value)];
    if (kind === "undefined" || kind === "null")
      return [
        ...typeErrorOf(b, kind === "undefined" ? undefinedMessage : nullMessage),
        b.intrinsic(site, "js.value.undefined", [], value),
      ];
    return b.realmIntrinsic(primitiveBase(prototypes, kind)!, value);
  };
  // Functions and objects have the same base. The last, object arm already covers both.
  const kinds = admitted.filter((kind) => kind !== "function");
  const instrs = b.kindChain(site, receiver, result, arm, kinds, CARRIER);
  const block = { ...fn.blocks[0]!, instrs, terminator: { kind: "return" as const, values: [result] } };
  return { ...fn, blocks: [block], valueCount: b.valueCount() };
}
