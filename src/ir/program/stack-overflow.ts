// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The function that throws a program's RangeError where a recursion goes too deep. Nothing calls it until the program's
 * Wasm code is finished and counts how deep it is (`wasm/physical/count-stack-depth.ts`).
 */
import type { IrFunctionIdentity } from "../../shared/contracts/ir-identity.js";
import type { IrTerminalUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { anyNode } from "../../shared/identifier-positions.js";
import { ts } from "../../ts-api.js";
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { hasGuardedRecursion } from "../analysis/guarded-recursion.js";
import { asBlockId, asValueId, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { irString } from "../core/types.js";
import { type ProgramAbiDerivedUnitRecord, runtimeSupportUnit } from "./abi.js";
import { rangeError } from "./dynamic-realm-calls.js";
import { CARRIER } from "./dynamic-value-types.js";
import { hasProgramAccessors } from "./program-accessors.js";

/**
 * `functions`, with that function where a `try` of `sources` can catch that a recursion goes too deep. The runtime has
 * handlers, too, around the body of an async function for one: with only those a program keeps its whole depth. The
 * function belongs to `owner`, the code that runs first, and is added to `derivedUnits`.
 */
export function withStackOverflow(
  functions: readonly IrFunction[],
  sources: readonly ts.SourceFile[],
  owner: Pick<IrTerminalUnitRecord, "id" | "sourceId"> | undefined,
  derivedUnits: ProgramAbiDerivedUnitRecord[],
  allocations: AllocSiteRegistry,
): readonly IrFunction[] {
  if (!owner || !sources.some((source) => anyNode(source, ts.isTryStatement))) return functions;
  if (!hasGuardedRecursion(functions, hasProgramAccessors(functions))) return functions;
  const unit = runtimeSupportUnit(owner, "runtime-support:stack-overflow");
  derivedUnits.push(unit);
  return [...functions, stackOverflowFunction(unit.id, allocations)];
}

function stackOverflowFunction(unitId: IrFunctionIdentity["unitId"], allocations: AllocSiteRegistry): IrFunction {
  let valueCount = 0;
  const fresh = () => asValueId(valueCount++);
  const text = (value: string, result: IrValueId, message?: true): IrInstr => ({
    kind: "string.const",
    value,
    ...(message && { message }),
    result,
    resultType: irString,
    alloc: allocations.fresh("string", irString),
  });
  const instrs = rangeError({ fresh, text, carrier: CARRIER }, "Maximum call stack size exceeded");
  const terminator = { kind: "return", values: [] } as const;
  const block = { id: asBlockId(0), blockArgs: [], blockArgTypes: [], instrs, terminator };
  return {
    unitId,
    name: "__stack_overflow",
    params: [],
    resultTypes: [],
    blocks: [block],
    exported: false,
    valueCount,
  };
}
