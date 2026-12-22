// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Own properties as descriptor objects (FromPropertyDescriptor, §6.2.6.4) and what an algorithm asks of their fields. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, booleanConst, type Arm } from "./dynamic-value-chains.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";

/** `then` with the own property `key` of `target`, which is no proxy: its descriptor object, or `undefined`. */
export const ownDescriptor =
  (b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId, key: IrValueId, then: (descriptor: IrValueId) => Arm) =>
  (result: IrValueId): IrInstr[] => {
    const descriptor = b.fresh();
    const read: Arm = (r) => [realmCall("js.object.own-descriptor", [target, key], descriptor), ...then(descriptor)(r)];
    return unlessUnheldOwnKey(b, instr, b.program, target, undefined, read, key)(result);
  };

/** The Boolean ToBoolean(Get(descriptor, `field`)) into `result`. */
export function descriptorFlag(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  descriptor: IrValueId,
  field: string,
  result: IrValueId,
) {
  const value = b.fresh();
  const read = getNamed(b, descriptor, field, value);
  return [...read.instrs, read.get, b.intrinsic(instr, "js.value.to_boolean", [value], result)];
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
  const read = getNamed(b, descriptor, field, value);
  return [
    ...read.instrs,
    read.get,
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
