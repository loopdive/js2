// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8686) SetterThatIgnoresPrototypeProperties(this, home, p, v) (§7.3.35), the setter of an accessor that lets an
 * object that inherits it have a property of its own: Error.prototype's `stack`, and
 * %IteratorPrototype%'s `constructor` and @@toStringTag. Its steps are the `Object` statics'
 * and PutValue's, so a proxy `this` answers them by its traps.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import { objectStatic, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dataObject, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, objectKinds } from "./dynamic-value-kinds.js";

/**
 * CreateDataPropertyOrThrow(`object`, `key`, `value`) (§7.3.7), or CreateNonEnumerableDataPropertyOrThrow (§7.3.8) where
 * the property is not `enumerable`. A proxy answers by its trap.
 */
export function createDataProperty(
  b: ObjectStaticBuilders,
  instr: BuiltinCall["instr"],
  object: IrValueId,
  key: IrValueId,
  value: IrValueId,
  enumerable: boolean,
): IrInstr[] {
  const [yes, attributes] = [b.fresh(), b.fresh()];
  const listed = enumerable ? yes : b.fresh();
  return [
    ...boxedBoolean(b, instr, (s) => [booleanConst(true, s)], yes),
    ...(enumerable ? [] : boxedBoolean(b, instr, (s) => [booleanConst(false, s)], listed)),
    ...dataObject(
      b,
      [
        ["value", value],
        ["writable", yes],
        ["enumerable", listed],
        ["configurable", yes],
      ],
      attributes,
      "js.object.create-null",
    ),
    ...objectStatic(b, instr, "defineProperty", [object, key, attributes], b.fresh()),
  ];
}

/** `home`: the object that owns the accessor `name`, whose property key is `key`. */
export function prototypeIgnoringSetter(
  b: ObjectStaticBuilders,
  { instr, receiver, detached }: BuiltinCall,
  home: Arm,
  { name, key, instrs: keyInstrs }: { readonly name: string; readonly key: IrValueId; readonly instrs: IrInstr[] },
  value: IrValueId,
): Arm {
  const kinds = receiverKinds(b, receiver, detached);
  const [object, homeObject, isHome] = [b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(object, objectKinds(kinds));
  const unread = (r: IrValueId) => b.intrinsic(instr, "js.value.undefined", [], r);
  const create: Arm = (r) => [...createDataProperty(b, instr, object, key, value, true), unread(r)];
  const assign: Arm = (r) =>
    computedMemberAccess(
      b.memberAccess,
      { instr, recv: object, key, mode: { kind: "write", value, failure: "throw" } },
      r,
    );
  const own: Arm = (r) => {
    const [descriptor, absent] = [b.fresh(), b.fresh()];
    return [
      ...keyInstrs,
      ...objectStatic(b, instr, "getOwnPropertyDescriptor", [object, key], descriptor),
      ...b.kindTest(instr, "undefined", descriptor, absent),
      b.branch(absent, create, assign, r, CARRIER),
    ];
  };
  const onObject: Arm = (r) => [
    carried(receiver, object),
    ...home(homeObject),
    b.intrinsic(instr, "js.value.strict_eq", [object, homeObject], isHome),
    b.branch(
      isHome,
      (s) => typeErrorAnswer(b, instr, `Cannot assign to '${name}' of a built-in prototype`, s),
      own,
      r,
      CARRIER,
    ),
  ];
  return (result) =>
    b.answeringProxies.splitKinds(
      instr,
      receiver,
      (kind) => IS_OBJECT[kind],
      onObject,
      () => (r) => typeErrorAnswer(b, instr, `set ${name} called on non-object`, r),
      result,
      CARRIER,
    );
}
