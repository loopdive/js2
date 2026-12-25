// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8582) The objects built from what an iterable yields: AddEntriesFromIterable (§24.1.1.2), which a keyed
 * collection's constructor runs too, `Object.fromEntries` (§20.1.2.7) on it, and GroupBy (§7.3.35) with
 * `Object.groupBy` (§20.1.2.13). The iteration is {@link forEachIterated}, whose iterator a throwing step closes.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { createDataProperty, emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { requireCallable } from "./dynamic-builtin-methods.js";
import { forEachIterated } from "./dynamic-iterated-values.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

/** `add` of the key and the value of each entry object `iterable` yields, for `what`; no object is the TypeError. */
export function forEachEntry(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  what: string,
  add: (key: IrValueId, value: IrValueId) => IrInstr[],
): IrInstr[] {
  return forEachIterated(b, instr, iterable, what, (item) => {
    const [zero, one, key, value] = Array.from({ length: 4 }, b.fresh);
    const object = holdsObject(b, instr, item);
    const fields: Arm = (r) => [
      numberConst(0, zero),
      ...getIndex(b, item, zero, key),
      numberConst(1, one),
      ...getIndex(b, item, one, value),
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

/** Where GroupBy keeps its groups. */
export interface Groups {
  /** The callback's answer as a key into the result. */
  readonly keyOf: (answer: IrValueId, key: IrValueId) => IrInstr[];
  /** The group of a key into `group` (`undefined` for none), and the store of a new one at the place `instrs` found. */
  readonly find: (
    key: IrValueId,
    group: IrValueId,
  ) => { readonly instrs: IrInstr[]; readonly add: (group: IrValueId) => IrInstr[] };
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
  const group: Arm = (r) => {
    const self = b.fresh();
    const append = (value: IrValueId, index: IrValueId): IrInstr[] => {
      const [position, answer, key, found, missing, list, length] = Array.from({ length: 7 }, b.fresh);
      b.kinds.learn(found, ["undefined", "object"]);
      b.kinds.learn(list, ["object"]);
      const { instrs, add } = groups.find(key, found);
      return [
        b.intrinsic(instr, "js.number.box", [index], position),
        ...callbackCall(b, instr, what, callback, self, [value, position], answer),
        ...groups.keyOf(answer, key),
        ...instrs,
        ...b.kindTest(instr, "undefined", found, missing),
        b.branch(
          missing,
          (s) => [...emptyArray(b, s), ...add(s)],
          (s) => [carried(found, s)],
          list,
          CARRIER,
        ),
        ...lengthOfArrayLike(b, instr, list, length).instrs,
        createIndex(list, length, value),
      ];
    };
    return [
      b.intrinsic(instr, "js.value.undefined", [], self),
      ...forEachIterated(b, instr, items, what, append),
      carried(grouped, r),
    ];
  };
  return (r) => requireCallable(b, instr, callback, `The callback of ${what} is not a function`, group, r);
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
    find: (key, group) => ({
      instrs: [realmCall("js.object.get", [object, key, object], group)],
      add: (made) => createDataProperty(b, object, key, made),
    }),
  };
  const group = groupBy(b, instr, "Object.groupBy", operands, groups, object);
  return (r) => [realmCall("js.object.create-null", [], object), ...group(r)];
};
