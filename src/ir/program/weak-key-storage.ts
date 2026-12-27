// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10059) Where the startup loader proved a permanent, empty weak collection, it gave that collection one
// private field keyed by itself. The field record is an identity token. It has no reference back to the
// collection. Neither a source class nor a property can name it.
import type { KeyedCollection } from "../../shared/contracts/keyed-collections.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId } from "./builtin-prototype-keys.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried, i32Const } from "./dynamic-value-types.js";

/**
 * A private one-key store uses the same lookup, update and deletion algorithms. Its lifetime follows the
 * key, even when the value points back to the key. A missing read never allocates a store. A symbol or
 * another key without an object holder continues to use the receiver's vectors.
 */
export function weakKeyStorage(
  b: ObjectStaticBuilders,
  collection: KeyedCollection,
  receiver: IrValueId,
  key: IrValueId,
  insert: boolean,
  result: IrValueId,
): IrInstr[] {
  const ordinary: Arm = (r) => [carried(receiver, r)];
  const field =
    (object: IrValueId, owner: IrValueId, missing: Arm, found: (cell: IrValueId) => Arm): Arm =>
    (r) => {
      const [cell, absent] = [b.fresh(), b.fresh()];
      return [
        ...b.selectorCall("js.object.private-field-find", [object, owner], 0, cell),
        { kind: "unary", op: "ref.is_null", rand: cell, result: absent, resultType: BOOLEAN },
        b.branch(absent, missing, found(cell), r, CARRIER),
      ];
    };
  const create =
    (token: IrValueId): Arm =>
    (r) => {
      const [index, count, store, added] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
      return [
        i32Const(0, index),
        i32Const(1, count),
        ...b.selectorCall("js.object.create-collection", [], realmConstructorId(collection.name)!.selector, store),
        realmCall("js.object.private-field-add", [key, token, index, count, store], added),
        b.branch(added, (s) => [carried(store, s)], ordinary, r, CARRIER),
      ];
    };
  return field(receiver, receiver, ordinary, (token) =>
    field(key, token, insert ? create(token) : ordinary, (slot) => (r) => [
      realmCall("js.object.private-field-read", [slot], r),
    ]),
  )(result);
}
