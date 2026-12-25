// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9058) The Number element of a TypedArray, read or written at the site of the access: one call that takes and gives
 * plain numbers, in front of the access as it is for every other object, key and value. Only a program that holds
 * TypedArrays has it.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { numberOrNaN, whereNumber } from "./dynamic-index-operations.js";
import type { MemberAccessBuilders, MemberSite } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, F64, booleanConst, booleanOf } from "./dynamic-value-types.js";

/**
 * Whether `site` may be an element read or a plain write of a Number. A receiver of its own (Reflect.get, Reflect.set)
 * and a write that answers whether it succeeded (Reflect.set) ask more than the element.
 */
function mayBeElement(b: MemberAccessBuilders, { recv, key, mode }: MemberSite): boolean {
  if (b.typedArrayWrite === undefined || mode.kind === "delete" || mode.receiver !== undefined) return false;
  if (mode.kind === "write" && (mode.failure === "answer" || !b.kindsOf(mode.value).includes("number"))) return false;
  return b.kindsOf(recv).includes("object") && b.kindsOf(key).includes("number");
}

/** `site` into `result`: the Number element of a TypedArray where it is one, else `other`. */
export function typedElementOr(b: MemberAccessBuilders, site: MemberSite, other: Arm, result: IrValueId): IrInstr[] {
  const { instr, recv, key, mode } = site;
  if (mode.kind === "delete" || !mayBeElement(b, site)) return other(result);
  const [index, found] = [b.fresh(), b.fresh()];
  const toIndex = numberOrNaN(b, instr, key, index);
  if (mode.kind === "read") {
    const element = b.fresh();
    return [
      ...toIndex,
      realmCall("js.object.typed-array-read-number", [recv, index], element),
      // NaN is what no element gives.
      booleanOf("f64.eq", element, element, found),
      b.branch(found, (r) => [b.intrinsic(instr, "js.number.box", [element], r)], other, result, b.carrier),
    ];
  }
  const write: Arm = (r) => {
    const number = b.fresh();
    return [
      b.intrinsic(instr, "js.number.unbox", [mode.value], number),
      realmCall("js.object.typed-array-write-number", [recv, index, number], r),
    ];
  };
  return [
    ...toIndex,
    ...whereNumber(b, instr, mode.value, write, (r) => [booleanConst(false, r)], found, BOOLEAN),
    b.branch(found, (r) => [b.intrinsic(instr, "js.value.undefined", [], r)], other, result, b.carrier),
  ];
}
