// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8651) The loop over a list of property keys, and `Object.getOwnPropertyDescriptors`, which is that loop with one
 * descriptor per own key.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { lengthOfArrayLike } from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { numberConst } from "./dynamic-value-types.js";

/** `visit` for each key of the realm array that `list` answers, made once, in order; `name` is the loop's slot. */
export function forEachKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  list: Arm,
  visit: (key: IrValueId) => IrInstr[],
): IrInstr[] {
  const [keys, length, zero] = [b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(keys, ["object"]);
  return [
    ...list(keys),
    ...lengthOfArrayLike(b, instr, keys, length).instrs,
    numberConst(0, zero),
    ...indexLoop(b, name, zero, length, (index) => {
      const key = b.fresh();
      return [...getIndex(b, keys, index, key), ...visit(key)];
    }),
  ];
}

/**
 * [[GetOwnProperty]](`key`), then `then` with the descriptor it answers, or nothing where it answers `undefined`.
 */
export type DescribeKey = (key: IrValueId, then: (descriptor: IrValueId) => IrInstr[]) => IrInstr[];

/**
 * {@link DescribeKey} of an `object` that is no proxy, for the keys of its own list: no program code runs between the
 * list and a descriptor, so none is missing.
 */
export const ordinaryDescriptor =
  (b: ObjectStaticBuilders, object: IrValueId): DescribeKey =>
  (key, then) => {
    const descriptor = b.fresh();
    return [realmCall("js.object.own-descriptor", [object, key], descriptor), ...then(descriptor)];
  };

/**
 * §20.1.2.9 Object.getOwnPropertyDescriptors after ToObject: a new object with the descriptor of each key of `list`,
 * the object's own keys, Symbols included, under that key.
 */
export function ownPropertyDescriptors(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  list: Arm,
  describe: DescribeKey,
  result: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [
    realmCall("js.object.create-default", [], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...forEachKey(b, instr, "described key", list, (key) =>
      describe(key, (descriptor) => [realmCall("js.object.define-data", [result, key, descriptor, word])]),
    ),
  ];
}
