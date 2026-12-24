// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8903) §B.2.2.1 Object.prototype's accessor `__proto__`, and (#8725) §B.2.2.2-5 its `__defineGetter__`, `__defineSetter__`, `__lookupGetter__` and
 * `__lookupSetter__`, over the internal methods as `Object.defineProperty`, `Object.getOwnPropertyDescriptor` and
 * `Object.getPrototypeOf` run them ({@link objectStatic}), a proxy's traps included.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectAccessorMethod } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeObject } from "./dynamic-array-like.js";
import { receiverKinds, requireCallable, type Algorithm } from "./dynamic-builtin-methods.js";
import { VALUE, slotValue, writeSlot } from "./dynamic-index-loop.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import { objectStatic, toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  TO_OBJECT,
  createDataProperties,
  getNamed,
  operand,
  realmCall,
  typeErrorAnswer,
} from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, objectKinds } from "./dynamic-value-kinds.js";

type Field = "get" | "set";

/** ToObject of the call's `this` into `object`, a proxy itself: every later step answers one by its traps. */
const thisObject = (b: ObjectStaticBuilders, call: BuiltinCall, method: string, object: IrValueId): IrInstr[] =>
  arrayLikeObject(
    { ...b, kindChain: b.answeringProxies.kindChain },
    call.instr,
    call.receiver,
    receiverKinds(b, call.receiver, call.detached),
    `Object.prototype.${method} receiver`,
    undefined,
    object,
  );

/**
 * The attributes object of an enumerable, configurable property with `accessor` as its `field`. It has no prototype:
 * ToPropertyDescriptor reads nothing the program can add.
 */
function accessorAttributes(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  field: Field,
  accessor: IrValueId,
  attributes: IrValueId,
): IrInstr[] {
  const yes = b.fresh();
  return [
    realmCall("js.object.create-null", [], attributes),
    ...boxedBoolean(b, instr, (r) => [booleanConst(true, r)], yes),
    ...createDataProperties(b, attributes, [
      [field, accessor],
      ["enumerable", yes],
      ["configurable", yes],
    ]),
  ];
}

/** §B.2.2.2-3: ToObject(this), IsCallable of the accessor, then ToPropertyKey and DefinePropertyOrThrow. */
const define =
  (method: ObjectAccessorMethod, field: Field): Algorithm =>
  (b, call, result) => {
    const { instr, args } = call;
    const [name, accessor] = [operand(b, instr, args[0]), operand(b, instr, args[1])];
    const [object, attributes] = [b.fresh(), b.fresh()];
    b.kinds.learn(attributes, ["object"]);
    const defined: Arm = (r) => [
      ...accessorAttributes(b, instr, field, accessor.value, attributes),
      ...objectStatic(b, instr, "defineProperty", [object, name.value, attributes], b.fresh()),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
    return [
      ...name.instrs,
      ...accessor.instrs,
      ...thisObject(b, call, method, object),
      ...requireCallable(b, instr, accessor.value, `${method}: the accessor is not a function`, defined, result),
    ];
  };

/** The descriptor object `descriptor`'s own `field`, `undefined` where it describes a data property. */
const accessorOf =
  (b: ObjectStaticBuilders, instr: IrInstr, descriptor: IrValueId, field: Field): Arm =>
  (result) => {
    const [owned, value] = [b.fresh(), b.fresh()];
    const read = getNamed(b, descriptor, field, value);
    return [
      ...read.instrs,
      ...b.selectorCall("js.object.has-own", [descriptor, read.key], 0, owned),
      b.branch(
        owned,
        (r) => [read.get, carried(value, r)],
        (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
        result,
        CARRIER,
      ),
    ];
  };

/**
 * §B.2.2.4-5: ToObject(this) and ToPropertyKey, then the first own property under the key on the [[Prototype]] chain.
 * The loop's condition reads the current object's own property into a slot, its body moves to the prototype.
 */
const lookup =
  (method: ObjectAccessorMethod, field: Field): Algorithm =>
  (b, call, result) => {
    const { instr, args } = call;
    const name = operand(b, instr, args[0]);
    const [object, key, none, isNull, proceed, next, absent] = Array.from({ length: 7 }, b.fresh);
    const [cursor, found] = [b.slot(`${method} object`, VALUE), b.slot(`${method} descriptor`, VALUE)];
    const objects = objectKinds(b.admitted);
    const at = slotValue(b, cursor, [...objects, "null"]);
    const holder = slotValue(b, cursor, objects);
    const descriptor = slotValue(b, found, ["object", "undefined"]);
    // A constant name stays visible to the query, whose abort for a key the realm's root lacks asks for it.
    const constant = constantArgumentOf(b.definitions, name.value) !== undefined;
    const queried = constant ? name.value : key;
    const misses: Arm = (r) => {
      const own = b.fresh();
      b.kinds.learn(own, ["object", "undefined"]);
      return [
        ...objectStatic(b, instr, "getOwnPropertyDescriptor", [at.value, queried], own),
        writeSlot(found, own),
        ...b.kindTest(instr, "undefined", own, r, BOOLEAN),
      ];
    };
    return [
      ...name.instrs,
      ...thisObject(b, call, method, object),
      ...(constant ? [] : toPropertyKey(b, instr, name.value, key)),
      b.intrinsic(instr, "js.value.undefined", [], none),
      writeSlot(cursor, object),
      writeSlot(found, none),
      {
        kind: "while.loop",
        cond: [
          at.read,
          ...b.kindTest(instr, "null", at.value, isNull, BOOLEAN),
          b.branch(isNull, (r) => [booleanConst(false, r)], misses, proceed, BOOLEAN),
        ],
        condValue: proceed,
        body: [holder.read, ...objectStatic(b, instr, "getPrototypeOf", [holder.value], next), writeSlot(cursor, next)],
        result: null,
        resultType: null,
      },
      descriptor.read,
      ...b.kindTest(instr, "undefined", descriptor.value, absent, BOOLEAN),
      b.branch(
        absent,
        (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
        accessorOf(b, instr, descriptor.value, field),
        result,
        CARRIER,
      ),
    ];
  };

/** §B.2.2.1.1 get `__proto__`: the prototype of ToObject(`this`). */
export const getProto: Algorithm = (b, { instr, receiver }, result) =>
  objectStatic(b, instr, "getPrototypeOf", [receiver], result);

/**
 * §B.2.2.1.2 set `__proto__`: Object.setPrototypeOf of `this`, whose TypeErrors are RequireObjectCoercible's and a
 * refused change's, but a value that is no prototype changes nothing; it answers `undefined`.
 */
export const setProto: Algorithm = (b, { instr, receiver, args }, result) => {
  const proto = operand(b, instr, args[0]);
  const unread: Arm = (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];
  const unchanged: Arm = (r) =>
    b.splitKinds(
      instr,
      receiver,
      (kind) => kind === "null" || kind === "undefined",
      (s) => typeErrorAnswer(b, instr, TO_OBJECT, s),
      () => unread,
      r,
      CARRIER,
    );
  return [
    ...proto.instrs,
    ...b.answeringProxies.splitKinds(
      instr,
      proto.value,
      (kind) => kind === "null" || IS_OBJECT[kind],
      (r) => [...objectStatic(b, instr, "setPrototypeOf", [receiver, proto.value], b.fresh()), ...unread(r)],
      () => unchanged,
      result,
      CARRIER,
    ),
  ];
};

export const OBJECT_ACCESSOR_ALGORITHMS: Readonly<Record<ObjectAccessorMethod, Algorithm>> = {
  __defineGetter__: define("__defineGetter__", "get"),
  __defineSetter__: define("__defineSetter__", "set"),
  __lookupGetter__: lookup("__lookupGetter__", "get"),
  __lookupSetter__: lookup("__lookupSetter__", "set"),
};
