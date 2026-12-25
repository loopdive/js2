// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Own properties as descriptor objects (FromPropertyDescriptor, §6.2.6.4) and what an algorithm asks of their fields. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { objectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, realmCall } from "./dynamic-realm-calls.js";
import { createDataProperty } from "./dynamic-array-like.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { statementIf } from "./dynamic-value-types.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";
import { byProxy } from "./proxy-dispatch.js";

/** `then` with the own property `key` of the object `target`: its descriptor object, or `undefined`. */
export const ownDescriptor =
  (b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId, key: IrValueId, then: (descriptor: IrValueId) => Arm) =>
  (result: IrValueId): IrInstr[] => {
    const descriptor = b.fresh();
    const read: Arm = (r) => [objectOperation(b, "own-descriptor", [target, key], descriptor), ...then(descriptor)(r)];
    if (b.kinds.kindsOf(target).includes("proxy")) return read(result);
    return unlessUnheldOwnKey(b, instr, b.program, target, { key, known: undefined }, read)(result);
  };

/** The fields of a property descriptor in the order ToPropertyDescriptor (§6.2.6.5) reads them. */
const DESCRIPTOR_FIELDS = ["enumerable", "configurable", "value", "writable", "get", "set"] as const;

/** `result`, a new object that holds the fields the proxy `attributes` answers by its `has` and `get` traps. */
function proxyAttributes(b: ObjectStaticBuilders, attributes: IrValueId, result: IrValueId): IrInstr[] {
  const readField = (name: string): IrInstr[] => {
    const [has, value] = [b.fresh(), b.fresh()];
    const { key, instrs } = namedKey(b, name);
    return [
      ...instrs,
      objectOperation(b, "has", [attributes, key], has),
      statementIf(has, [
        objectOperation(b, "get", [attributes, key, attributes], value),
        ...createDataProperty(b, result, key, value),
      ]),
    ];
  };
  return [realmCall("js.object.create-null", [], result), ...DESCRIPTOR_FIELDS.flatMap(readField)];
}

/**
 * (#9343) `then` with `attributes` as a value whose descriptor fields the realm reads: a proxy's are read by its traps
 * into an ordinary object first.
 */
export function ordinaryAttributes(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  attributes: IrValueId,
  then: (attributes: IrValueId) => Arm,
): Arm {
  const kinds = b.kinds.kindsOf(attributes);
  if (!kinds.includes("proxy")) return then(attributes);
  const ordinary = b.fresh();
  b.kinds.learn(ordinary, [...new Set([...kinds.filter((kind) => kind !== "proxy"), "object" as const])]);
  const read = byProxy(
    b,
    instr,
    attributes,
    (proxy) => (r) => proxyAttributes(b, proxy, r),
    (object) => (r) => [carried(object, r)],
    CARRIER,
  );
  return (result) => [...read(ordinary), ...then(ordinary)(result)];
}

/** ToPropertyDescriptor (§6.2.6.5) of `attributes`: a new object without a prototype that holds the fields they have. */
export function toPropertyDescriptor(b: ObjectStaticBuilders, attributes: IrValueId, fields: IrValueId): IrInstr[] {
  b.kinds.learn(fields, ["object"]);
  return [
    realmCall("js.object.create-null", [], fields),
    realmCall("js.object.descriptor-fields", [fields, attributes]),
  ];
}

/** Whether the descriptor object has the field `name`, into the Boolean `result`, and the field's key. */
export function hasField(
  b: ObjectStaticBuilders,
  descriptor: IrValueId,
  name: string,
  result: IrValueId,
): ReturnType<typeof namedKey> {
  const { key, instrs } = namedKey(b, name);
  return { key, instrs: [...instrs, ...b.selectorCall("js.object.has-own", [descriptor, key], 0, result)] };
}

/**
 * The field `name` of a descriptor into `result`: the descriptor object's own property, or `undefined`. What a program
 * puts on Object.prototype is no field.
 */
export function descriptorField(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  descriptor: IrValueId,
  name: string,
  result: IrValueId,
): IrInstr[] {
  const own = b.fresh();
  const { key, instrs } = hasField(b, descriptor, name, own);
  return [
    ...instrs,
    b.branch(
      own,
      (r) => [realmCall("js.object.get", [descriptor, key, descriptor], r)],
      (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
      result,
      CARRIER,
    ),
  ];
}

/** The Boolean ToBoolean of the descriptor's `field` into `result`. */
export function descriptorFlag(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  descriptor: IrValueId,
  field: string,
  result: IrValueId,
) {
  const value = b.fresh();
  return [
    ...descriptorField(b, instr, descriptor, field, value),
    b.intrinsic(instr, "js.value.to_boolean", [value], result),
  ];
}

/** `when` where the descriptor's `field` is false, else `false`, into the Boolean `result`. */
export function unlessDescriptorFlag(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  descriptor: IrValueId,
  field: string,
  when: Arm,
  result: IrValueId,
): IrInstr[] {
  const set = b.fresh();
  return [
    ...descriptorFlag(b, instr, descriptor, field, set),
    b.branch(set, (s) => [booleanConst(false, s)], when, result, BOOLEAN),
  ];
}

/** `when` where the descriptor object has the field `field` and it is false, else `false`, into the Boolean `result`. */
export function whereSetFalse(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  descriptor: IrValueId,
  field: string,
  when: Arm,
  result: IrValueId,
): IrInstr[] {
  const [value, unset] = [b.fresh(), b.fresh()];
  return [
    ...descriptorField(b, instr, descriptor, field, value),
    ...b.kindTest(instr, "undefined", value, unset),
    b.branch(
      unset,
      (s) => [booleanConst(false, s)],
      (s) => unlessDescriptorFlag(b, instr, descriptor, field, when, s),
      result,
      BOOLEAN,
    ),
  ];
}
