// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8582) The objects built from what an iterable yields: AddEntriesFromIterable (§24.1.1.2), which a keyed
 * collection's constructor runs too, `Object.fromEntries` (§20.1.2.7) on it, and GroupBy (§7.3.35) with
 * `Object.groupBy` (§20.1.2.13). The iteration is {@link forEachIterated}, whose iterator a throwing step closes.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { createDataElement, createDataProperty, emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { forEachIterated } from "./dynamic-for-of.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** `add` of the key and the value of each entry object `iterable` yields, for `what`; no object is the TypeError. */
export function forEachEntry(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  add: (key: IrValueId, value: IrValueId) => IrInstr[],
): IrInstr[] {
  return forEachIterated(b, instr, iterable, what, (item) => {
    const [key, value] = [b.fresh(), b.fresh()];
    const [readKey, readValue] = [getNamed(b, item, "0", key), getNamed(b, item, "1", value)];
    const object = holdsObject(b, instr, item);
    const fields: Arm = (r) => [
      ...readKey.instrs,
      readKey.get,
      ...readValue.instrs,
      readValue.get,
      ...add(key, value),
      carried(item, r),
    ];
    const invalid: Arm = (r) => typeErrorAnswer(b, instr, "Iterator value is not an entry object", r);
    return [...object.instrs, b.branch(object.cond, fields, invalid, b.fresh(), CARRIER)];
  });
}

/** `Object.fromEntries(iterable)`: GetIterator throws the TypeError RequireObjectCoercible has for a missing one. */
export const objectFromEntries = (b: ObjectStaticBuilders, instr: IrInstr, iterable: IrValueId): Arm => {
  const define = (object: IrValueId) => (key: IrValueId, value: IrValueId) => {
    const property = b.fresh();
    return [...toPropertyKey(b, instr, key, property), ...createDataProperty(b, object, property, value)];
  };
  return (r) => [
    realmCall("js.object.create-default", [], r),
    ...forEachEntry(b, instr, iterable, "Object.fromEntries", define(r)),
  ];
};

/** Where GroupBy keeps its groups: the group of a key (`undefined` for none) and the store of a new one. */
export interface Groups {
  /** The callback's answer as a key into the result. */
  readonly keyOf: (answer: IrValueId, key: IrValueId) => IrInstr[];
  readonly find: (key: IrValueId, group: IrValueId) => IrInstr[];
  readonly add: (key: IrValueId, group: IrValueId) => IrInstr[];
}

/**
 * GroupBy of `items` by `callback` into `groups`, for `what`, then `grouped`. Each group is the Array it ends as from
 * the start: no program reaches it before the iteration is done.
 */
export function groupBy(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  [items, callback]: readonly [IrValueId, IrValueId],
  groups: Groups,
  grouped: IrValueId,
): Arm {
  const callable = b.holds(instr, callback, ["function"]);
  const group: Arm = (r) => {
    const self = b.fresh();
    const append = (value: IrValueId, index: IrValueId): IrInstr[] => {
      const [position, answer, key, found, missing, list, length] = Array.from({ length: 7 }, b.fresh);
      b.kinds.learn(found, ["undefined", "object"]);
      b.kinds.learn(list, ["object"]);
      return [
        b.intrinsic(instr, "js.number.box", [index], position),
        ...callbackCall(b, instr, what, callback, self, [value, position], answer),
        ...groups.keyOf(answer, key),
        ...groups.find(key, found),
        ...b.kindTest(instr, "undefined", found, missing),
        b.branch(
          missing,
          (s) => [...emptyArray(b, s), ...groups.add(key, s)],
          (s) => [carried(found, s)],
          list,
          CARRIER,
        ),
        ...lengthOfArrayLike(b, instr, list, length).instrs,
        ...createDataElement(b, list, length, value),
      ];
    };
    return [
      b.intrinsic(instr, "js.value.undefined", [], self),
      ...forEachIterated(b, instr, items, what, append),
      carried(grouped, r),
    ];
  };
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, `The callback of ${what} is not a function`, r);
  return (r) => [...callable.instrs, b.branch(callable.cond, group, invalid, r, CARRIER)];
}

/** `Object.groupBy(items, callback)`: the groups are the properties of an object without a prototype. */
export const objectGroupBy = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  operands: readonly [IrValueId, IrValueId],
): Arm => {
  const object = b.fresh();
  const groups: Groups = {
    keyOf: (answer, key) => toPropertyKey(b, instr, answer, key),
    find: (key, group) => [realmCall("js.object.get", [object, key, object], group)],
    add: (key, group) => createDataProperty(b, object, key, group),
  };
  const group = groupBy(b, instr, "Object.groupBy", operands, groups, object);
  return (r) => [realmCall("js.object.create-null", [], object), ...group(r)];
};
