// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8902) §10.4.5.3 [[DefineOwnProperty]] of a TypedArray's element key: ToPropertyDescriptor of the attributes, the
 * checks against an element's fixed attributes, then the conversion of the value and its write. The steps are the IR's,
 * as the element write's are (`typedArrayElementWrite`): a descriptor's getters and the value's ToNumber or ToBigInt may
 * call the program.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { whereSetFalse } from "./dynamic-descriptor-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, realmCall } from "./dynamic-realm-calls.js";
import { setTypedArrayElement } from "./dynamic-typed-array-elements.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst, statementIf } from "./dynamic-value-types.js";
import { SHARED_ELEMENT_OPERATION } from "./typed-array-element-keys.js";

/** Whether the descriptor object `fields` has the field `name`. */
const hasField =
  (b: ObjectStaticBuilders, fields: IrValueId, name: string): Arm =>
  (r) => {
    const { key, instrs } = namedKey(b, name);
    return [...instrs, ...b.selectorCall("js.object.has-own", [fields, key], 0, r)];
  };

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
  const [object, key, attributes] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  // Desc: a new object without a prototype that holds the fields the attributes have.
  const [fields, refused, index] = [b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(fields, ["object"]);
  const isNoIndex: Arm = (r) => {
    const own = b.fresh();
    return [
      ...b.selectorCall("js.object.has-own", [object, key], 0, own),
      { kind: "unary", op: "i32.eqz", rand: own, result: r, resultType: BOOLEAN },
    ];
  };
  const isSetFalse =
    (name: string): Arm =>
    (r) =>
      whereSetFalse(b, instr, fields, name, (s) => [booleanConst(true, s)], r);
  const write: Arm = (r) => {
    const [has, value] = [b.fresh(), b.fresh()];
    const { key: valueKey, instrs } = namedKey(b, "value");
    return [
      ...hasField(b, fields, "value")(has),
      statementIf(has, [
        ...instrs,
        realmCall("js.object.get", [fields, valueKey, fields], value),
        ...setTypedArrayElement(b, instr, object, index, value),
      ]),
      booleanConst(true, r),
    ];
  };
  return [
    realmCall("js.object.create-null", [], fields),
    realmCall("js.object.descriptor-fields", [fields, attributes]),
    ...anyOf(b, [
      isNoIndex,
      isSetFalse("configurable"),
      isSetFalse("enumerable"),
      hasField(b, fields, "get"),
      hasField(b, fields, "set"),
      isSetFalse("writable"),
    ])(refused),
    realmCall("js.object.typed-array-key", [object, key], index),
    b.branch(refused, (r) => [booleanConst(false, r)], write, instr.result!, BOOLEAN),
  ];
}

/** The body of the shared element operation, by helper symbol. */
export const ELEMENT_OPERATION_ALGORITHMS = [[SHARED_ELEMENT_OPERATION.helperOf("define"), defineElement]] as const;
