// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10199) Where a conversion looks up the methods of an object. An instance that is a struct (`classes/sealed-shapes.ts`)
 * has no property table, and no property of its own that a conversion asks for (`convertsByPrototype`). So its lookup
 * starts at the prototype in its header; the method then runs on the instance.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";

export function methodHolder(
  { fresh, branch }: Pick<ChainBuilders, "fresh" | "branch">,
  { convertedStructs: header }: Pick<LegalizationProgram, "convertedStructs">,
  value: IrValueId,
): { readonly instrs: readonly IrInstr[]; readonly holder: IrValueId } {
  if (!header) return { instrs: [], holder: value };
  const prototypeSlot = header.fields[0]!;
  const [isStruct, holder] = [fresh(), fresh()];
  const prototype = (result: IrValueId): IrInstr[] => {
    const struct = fresh();
    return [
      { kind: "coerce.from_externref", value, result: struct, resultType: { kind: "class", shape: header } },
      { kind: "class.get", value: struct, fieldName: prototypeSlot.name, result, resultType: CARRIER },
    ];
  };
  return {
    instrs: [
      { kind: "class.instanceof", value, targetShape: header, result: isStruct, resultType: BOOLEAN },
      branch(isStruct, prototype, (result) => [carried(value, result)], holder, CARRIER),
    ],
    holder,
  };
}
