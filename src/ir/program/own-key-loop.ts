// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8651) The loop over an object's own keys, and `Object.getOwnPropertyDescriptors`, which is that loop with one
 * descriptor per key.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { OwnKeyListContract } from "../runtime/contracts/manifest.js";
import { elementAt, lengthOfArrayLike } from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { numberConst } from "./dynamic-value-types.js";
import { ownKeyList } from "./own-property-guards.js";

/** `visit` for each key of the own-key list `contract` of `object`, listed once, in order; `name` is the loop's slot. */
export function forEachOwnKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: string,
  object: IrValueId,
  contract: OwnKeyListContract,
  visit: (key: IrValueId) => IrInstr[],
): IrInstr[] {
  const [keys, length, zero] = [b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(keys, ["object"]);
  return [
    ...ownKeyList(b, instr, b.program, object, contract)(keys),
    ...lengthOfArrayLike(b, instr, keys, length).instrs,
    numberConst(0, zero),
    ...indexLoop(b, name, zero, length, (index) => {
      const key = b.fresh();
      return [...elementAt(b, keys, index, key), ...visit(key)];
    }),
  ];
}

/**
 * §20.1.2.9 Object.getOwnPropertyDescriptors after ToObject: a new object with the descriptor of each own property of
 * `object` under its key, Symbols included. No program code runs between the list and a descriptor, so none is
 * missing.
 */
export function ownPropertyDescriptors(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [
    realmCall("js.object.create-default", [], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...forEachOwnKey(b, instr, "described key", object, "js.object.own-keys", (key) => {
      const descriptor = b.fresh();
      return [
        realmCall("js.object.own-descriptor", [object, key], descriptor),
        realmCall("js.object.define-data", [result, key, descriptor, word]),
      ];
    }),
  ];
}
