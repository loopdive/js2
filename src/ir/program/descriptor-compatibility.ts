// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9082) What ValidateAndApplyPropertyDescriptor (§10.1.6.3) lets a descriptor change of an own property. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { descriptorField, descriptorFlag, hasField } from "./dynamic-descriptor-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst } from "./dynamic-value-types.js";

/**
 * Whether the own property whose complete descriptor object is `current` takes the descriptor `fields`: a configurable
 * one takes any. Another one keeps its flags and its kind (it gets no field it lacks), and where it is an accessor or
 * not writable its functions or value, but for the same ones. `isWritable`: whether it is writable, where its descriptor
 * does not tell ({@link takesOwnValue}).
 */
export function allowsChange(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  current: IrValueId,
  fields: IrValueId,
  isWritable: Arm = (r) => descriptorFlag(b, instr, current, "writable", r),
): Arm {
  const no: Arm = (r) => [booleanConst(false, r)];
  const yes: Arm = (r) => [booleanConst(true, r)];
  /** `test` where `fields` has the field `name`, else false. */
  const whereSet =
    (name: string, test: Arm): Arm =>
    (r) => {
      const has = b.fresh();
      return [...hasField(b, fields, name, has).instrs, b.branch(has, test, no, r, BOOLEAN)];
    };
  const changesFlag = (name: string): Arm =>
    whereSet(name, (r) => {
      const [before, after] = [b.fresh(), b.fresh()];
      return [
        ...descriptorFlag(b, instr, current, name, before),
        ...descriptorFlag(b, instr, fields, name, after),
        { kind: "binary", op: "i32.ne", lhs: before, rhs: after, result: r, resultType: BOOLEAN },
      ];
    });
  const not =
    (test: Arm): Arm =>
    (r) => {
      const holds = b.fresh();
      return [...test(holds), { kind: "unary", op: "i32.eqz", rand: holds, result: r, resultType: BOOLEAN }];
    };
  const adds = (name: string): Arm =>
    whereSet(
      name,
      not((r) => hasField(b, current, name, r).instrs),
    );
  const changesValue = (name: string): Arm =>
    whereSet(
      name,
      not((r) => {
        const [before, after] = [b.fresh(), b.fresh()];
        return [
          ...descriptorField(b, instr, current, name, before),
          ...descriptorField(b, instr, fields, name, after),
          realmCall("js.object.same-value", [before, after], r),
        ];
      }),
    );
  const values = ["value", "get", "set"];
  const any =
    (tests: readonly Arm[]): Arm =>
    (r) =>
      b.disjunction(tests, r).instrs;
  const loses = any([...["configurable", "enumerable"].map(changesFlag), ...[...values, "writable"].map(adds)]);
  const fixed = any([changesFlag("writable"), ...values.map(changesValue)]);
  const locked: Arm = (r) => {
    const [changed, writable] = [b.fresh(), b.fresh()];
    const sameKind: Arm = (s) => [...isWritable(writable), b.branch(writable, yes, not(fixed), s, BOOLEAN)];
    return [...loses(changed), b.branch(changed, no, sameKind, r, BOOLEAN)];
  };
  return (r) => {
    const configurable = b.fresh();
    return [
      ...descriptorFlag(b, instr, current, "configurable", configurable),
      b.branch(configurable, yes, locked, r, BOOLEAN),
    ];
  };
}

/**
 * (#9243) Whether the own property `key` of `object`, whose complete descriptor object is `current`, is writable and
 * takes the value it has. An export of a module namespace object reads as writable but refuses every write (§10.4.6.9),
 * and its define refuses what that of a read-only property does (§10.4.6.7).
 */
export const takesOwnValue =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, key: IrValueId, current: IrValueId): Arm =>
  (r) => {
    const writable = b.fresh();
    const writes: Arm = (s) => {
      const value = b.fresh();
      return [
        ...descriptorField(b, instr, current, "value", value),
        realmCall("js.object.set", [object, key, value, object], s),
      ];
    };
    return [
      ...descriptorFlag(b, instr, current, "writable", writable),
      b.branch(writable, writes, (s) => [booleanConst(false, s)], r, BOOLEAN),
    ];
  };
