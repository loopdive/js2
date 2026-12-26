// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8902) §10.4.5.3 [[DefineOwnProperty]] of a TypedArray's element key: the checks against an element's fixed
 * attributes, then the conversion of the value and its write. The steps are the IR's, as the element write's are
 * (`typedArrayElementWrite`): the value's ToNumber or ToBigInt may call the program. (#9725) An element of an immutable
 * buffer takes a descriptor that changes nothing.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { whereImmutable } from "./dynamic-array-like.js";
import { descriptorFlag, hasField, whereSetFalse } from "./dynamic-descriptor-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { setTypedArrayElement } from "./dynamic-typed-array-elements.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst, statementIf } from "./dynamic-value-types.js";
import { SHARED_ELEMENT_OPERATION } from "./typed-array-element-keys.js";

/** Whether any of `tests`, which call no program code, holds. */
const anyOf =
  (b: ObjectStaticBuilders, tests: readonly Arm[]): Arm =>
  (result) =>
    tests.reduceRight<Arm>(
      (rest, test) => (r) => {
        const holds = b.fresh();
        return [...test(holds), b.branch(holds, (s) => [booleanConst(true, s)], rest, r, BOOLEAN)];
      },
      (r) => [booleanConst(false, r)],
    )(result);

function defineElement(b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [object, key, fields] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  const [refused, index] = [b.fresh(), b.fresh()];
  const isNoIndex: Arm = (r) => {
    const own = b.fresh();
    return [
      ...b.selectorCall("js.object.has-own", [object, key], 0, own),
      { kind: "unary", op: "i32.eqz", rand: own, result: r, resultType: BOOLEAN },
    ];
  };
  const isSet =
    (name: string): Arm =>
    (r) =>
      hasField(b, fields, name, r).instrs;
  const isSetFalse =
    (name: string): Arm =>
    (r) =>
      whereSetFalse(b, instr, fields, name, (s) => [booleanConst(true, s)], r);
  const write: Arm = (r) => {
    const [has, value] = [b.fresh(), b.fresh()];
    const { key: valueKey, instrs } = hasField(b, fields, "value", has);
    return [
      ...instrs,
      statementIf(has, [
        realmCall("js.object.get", [fields, valueKey, fields], value),
        ...setTypedArrayElement(b, instr, object, index, value),
      ]),
      booleanConst(true, r),
    ];
  };
  const changesValue: Arm = (r) => {
    const [has, value, current, same] = Array.from({ length: 4 }, b.fresh);
    const { key: valueKey, instrs } = hasField(b, fields, "value", has);
    const differs: Arm = (s) => [
      realmCall("js.object.get", [fields, valueKey, fields], value),
      realmCall("js.object.get", [object, key, object], current),
      realmCall("js.object.same-value", [value, current], same),
      { kind: "unary", op: "i32.eqz", rand: same, result: s, resultType: BOOLEAN },
    ];
    return [...instrs, b.branch(has, differs, (s) => [booleanConst(false, s)], r, BOOLEAN)];
  };
  const isTrue =
    (name: string): Arm =>
    (r) =>
      descriptorFlag(b, instr, fields, name, r);
  const refuses = (tests: readonly Arm[]) =>
    anyOf(b, [isNoIndex, isSetFalse("enumerable"), isSet("get"), isSet("set"), ...tests]);
  const mutable: Arm = (r) => [
    ...refuses([isSetFalse("configurable"), isSetFalse("writable")])(refused),
    realmCall("js.object.typed-array-key", [object, key], index),
    b.branch(refused, (s) => [booleanConst(false, s)], write, r, BOOLEAN),
  ];
  const constant: Arm = (r) => {
    const changes = b.fresh();
    return [
      ...refuses([isTrue("configurable"), isTrue("writable"), changesValue])(changes),
      { kind: "unary", op: "i32.eqz", rand: changes, result: r, resultType: BOOLEAN },
    ];
  };
  return whereImmutable(b, object, constant, mutable)(instr.result!);
}

/** The body of the shared element operation, by helper symbol. */
export const ELEMENT_OPERATION_ALGORITHMS = [[SHARED_ELEMENT_OPERATION.helperOf("define"), defineElement]] as const;
