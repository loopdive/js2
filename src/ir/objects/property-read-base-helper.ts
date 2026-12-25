// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7756) A program's shared property read base: one derived function of the entry's first unit,
 * `(receiver, key) -> base`, which the eligible constant-key reads call for a receiver that is
 * no ordinary object (`program/dynamic-property-read-base.ts`). It is built once every unit is lowered, and only where
 * one of them called it.
 */
import type { IrFunctionIdentity } from "../../shared/contracts/ir-identity.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { irValueTypes } from "../analysis/value-types.js";
import { IrFunctionBuilder } from "../builder.js";
import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import { sharedReadBase } from "../program/dynamic-member-reads.js";
import { throwPropertyError } from "../program/dynamic-property-errors.js";
import { chainBuilders, knownKinds } from "../program/dynamic-value-chains.js";
import {
  admittedKinds,
  holdsFamily,
  type CarrierKind,
  type LegalizationProgram,
} from "../program/dynamic-value-kinds.js";
import { CARRIER, carried } from "../program/dynamic-value-types.js";

/**
 * One cold base selector for the sites whose kinds all use the same [[Get]]. It has an arm for every admitted kind; a
 * site calls it only where none of its own kinds needs another read (`constantRead`), so the other arms never run.
 */
export function buildSharedPropertyReadBase(
  identity: IrFunctionIdentity,
  allocations: AllocSiteRegistry,
  program: LegalizationProgram,
): IrFunction {
  const shape = new IrFunctionBuilder(identity, [CARRIER], false, allocations);
  const receiver = shape.addParam("receiver", CARRIER);
  const key = shape.addParam("key", CARRIER);
  shape.openBlock();
  shape.terminate({ kind: "return", values: [receiver] });
  const fn = shape.finish();
  const admitted = admittedKinds(program);
  const known = knownKinds(fn, irValueTypes(fn), new Map(), admitted);
  const b = {
    ...chainBuilders(fn, allocations, known, admitted, () => undefined),
    carrier: CARRIER,
    sharedPropertyErrors: program.sharedToPrimitive === true,
    root: holdsFamily(program, "object"),
    objects: program.objects,
  };
  const result = b.fresh();
  const site = carried(receiver, result);
  const arm = (kind: CarrierKind, value: IrValueId): IrInstr[] => {
    if (kind === "object" || kind === "function") return [carried(receiver, value)];
    if (kind === "undefined" || kind === "null")
      return [
        ...throwPropertyError(b, site, { access: "read", kind, name: key }),
        b.intrinsic(site, "js.value.undefined", [], value),
      ];
    return sharedReadBase(b, kind, value);
  };
  // Functions and objects have the same base. The last, object arm already covers both.
  const kinds = admitted.filter((kind) => kind !== "function");
  const instrs = b.kindChain(site, receiver, result, arm, kinds, CARRIER);
  const block = { ...fn.blocks[0]!, instrs, terminator: { kind: "return" as const, values: [result] } };
  return { ...fn, blocks: [block], valueCount: b.valueCount() };
}
