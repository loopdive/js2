// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { booleanOf } from "./dynamic-value-types.js";

/**
 * SameValueZero(`left`, `right`) (§7.2.11): strictly equal, or SameValue, which adds the one pair `===` misses (NaN,
 * NaN) and no other, as SameValue's one pair `===` holds and it does not (+0, -0) is `===`'s.
 */
export function sameValueZero(
  b: Pick<ChainBuilders, "fresh" | "intrinsic">,
  instr: IrInstr,
  left: IrValueId,
  right: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [equal, same] = [b.fresh(), b.fresh()];
  return [
    b.intrinsic(instr, "js.value.strict_eq", [left, right], equal),
    realmCall("js.object.same-value", [left, right], same),
    booleanOf("i32.or", equal, same, result),
  ];
}
