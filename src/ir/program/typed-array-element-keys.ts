// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8902) The sites whose operation takes other steps where the object is a TypedArray and the key names an element
 * (§10.4.5: an index or any other canonical numeric string), and the function they share for [[DefineOwnProperty]] of
 * one, whose steps (`dynamic-typed-array-define.ts`) are too many to write at every site.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, numberConst } from "./dynamic-value-types.js";
import type { OwnPropertyKey } from "./own-property-guards.js";
import { sharedCall, sharedFunctionFamily } from "./shared-function-family.js";

const PARAMETERS = { define: ["object", "key", "attributes"] } as const;

export const SHARED_ELEMENT_OPERATION = sharedFunctionFamily("typed_array_element", PARAMETERS, () => BOOLEAN);

/** The Boolean [[DefineOwnProperty]](`key`, ToPropertyDescriptor(`attributes`)) of the TypedArray `object`'s element. */
export const defineTypedArrayElement =
  (object: IrValueId, key: IrValueId, attributes: IrValueId): Arm =>
  (r) => [sharedCall({}, SHARED_ELEMENT_OPERATION.helperOf("define"), [object, key, attributes], r, BOOLEAN)];

/** CanonicalNumericIndexString (§7.1.21) of the string `key` is not `undefined`. */
const isCanonicalNumeric = (key: string): boolean => key === "-0" || String(Number(key)) === key;

/**
 * `element` where `object` is a TypedArray and `property` names an element, with the f64 index
 * `js.object.typed-array-key` answers (-1 for one no TypedArray has), else `ordinary`.
 */
export function whereTypedArrayElement(
  b: ObjectStaticBuilders,
  object: IrValueId,
  { key, known }: OwnPropertyKey,
  element: (index: IrValueId) => Arm,
  ordinary: Arm,
  resultType: IrType,
): Arm {
  const possible = holdsFamily(b.program, "typedArray") && (known === undefined || isCanonicalNumeric(known));
  if (!possible) return ordinary;
  return (result): IrInstr[] => {
    const [index, ordinaryKey, named] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      realmCall("js.object.typed-array-key", [object, key], index),
      numberConst(-2, ordinaryKey),
      { kind: "binary", op: "f64.gt", lhs: index, rhs: ordinaryKey, result: named, resultType: BOOLEAN },
      b.branch(named, element(index), ordinary, result, resultType),
    ];
  };
}
