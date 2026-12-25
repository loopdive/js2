// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * [[DefineOwnProperty]] as the statics of `Object` and `Reflect` and a proxy's forward run it: DefinePropertyOrThrow
 * (§7.3.8) and the Boolean the operation answers, of an ordinary object, an array, (#8902) a TypedArray, (#9295) a String
 * object and a proxy.
 */
import type { ObjectTrap } from "../../shared/contracts/proxy.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind } from "./builtin-method-algorithms.js";
import { descriptorFlag, toPropertyDescriptor } from "./dynamic-descriptor-objects.js";
import { allowsChange } from "./descriptor-compatibility.js";
import { constantArgumentOf, type ProxyArms } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dataObject, namedKey, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, type CarrierKind } from "./dynamic-value-kinds.js";
import { unlessStringObject, unlessUnheldOwnKey, type OwnPropertyKey } from "./own-property-guards.js";
import { byProxy } from "./proxy-dispatch.js";
import { defineTypedArrayElement, whereTypedArrayElement } from "./typed-array-element-keys.js";

/** The TypeError message of a proxy whose `trap` answers false. */
export const falsish = (trap: ObjectTrap): string => `'${trap}' on proxy: trap returned falsish`;

/** The attributes of CreateDataProperty(`value`) (§7.3.5), into `result`. */
export function dataPropertyAttributes(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const on = b.fresh();
  const flags = ["writable", "enumerable", "configurable"].map((name) => [name, on] as const);
  return [
    ...boxedBoolean(b, instr, (r) => [booleanConst(true, r)], on),
    ...dataObject(b, [["value", value], ...flags], result, "js.object.create-null"),
  ];
}

/** DefinePropertyOrThrow(`proxy`, `key`, ToPropertyDescriptor(`attributes`)) (§7.3.8), then `proxy`. */
export const defineOnProxy = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxies: ProxyArms,
  proxy: IrValueId,
  key: IrValueId,
  attributes: IrValueId,
): Arm =>
  orThrow(b, instr, falsish("defineProperty"), proxy, (r) =>
    proxies.internal(instr, "defineProperty", proxy, [key, attributes, "throw"], r),
  );

/** The Boolean `done` of an internal method of `object`, then `object`, or the TypeError `message` where it is false. */
export const orThrow =
  (b: ObjectStaticBuilders, instr: IrInstr, message: string, object: IrValueId, done: Arm): Arm =>
  (result) => {
    const answer = b.fresh();
    return [
      ...done(answer),
      b.branch(
        answer,
        (s) => [carried(object, s)],
        (s) => typeErrorAnswer(b, instr, message, s),
        result,
        CARRIER,
      ),
    ];
  };

/**
 * Whether a String object takes the descriptor `fields` for its character `key` (§10.4.3.2 step 2): only one that
 * changes nothing, so no define follows, which would store a second property of that key.
 */
const characterTakes =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, key: IrValueId, fields: IrValueId): Arm =>
  (r) => {
    const current = b.fresh();
    return [
      realmCall("js.object.own-descriptor", [object, key], current),
      ...allowsChange(b, instr, current, fields)(r),
    ];
  };

/** The define of `property` by where `object` keeps it: a TypedArray's element, a String object's character, or stored. */
const byStorage = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  property: OwnPropertyKey,
  { stored, element, character }: Readonly<Record<"stored" | "element" | "character", Arm>>,
): Arm => {
  const other = unlessStringObject(b, instr, b.program, object, property, stored, character);
  return whereTypedArrayElement(b, object, property, () => element, other, CARRIER);
};

/**
 * DefinePropertyOrThrow(object, key, ToPropertyDescriptor(attributes)) on an object that is no proxy (the realm's
 * define throws the TypeError where it fails, else {@link byStorage}'s arm), then `then`. `operand` is the value the key was converted from.
 * (#8166) Attributes that are a proxy are the run-time abort: the realm's ToPropertyDescriptor reads an ordinary
 * object's fields.
 */
export const definePropertyOrThrow = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  attributes: IrValueId,
  then: Arm,
  operand: IrValueId = key,
): Arm => {
  const property = { key, known: constantArgumentOf(b.definitions, operand) };
  const realmDefine: Arm = (r) => [realmCall("js.object.descriptor-define", [object, key, attributes]), ...then(r)];
  /** The define of a key that is no stored property: `done` answers whether the object took the descriptor. */
  const defineUnstored =
    (done: (fields: IrValueId) => Arm, message: string): Arm =>
    (r) => {
      const [fields, defined] = [b.fresh(), b.fresh()];
      const refused: Arm = (s) => typeErrorAnswer(b, instr, message, s);
      return [
        ...toPropertyDescriptor(b, attributes, fields),
        ...done(fields)(defined),
        b.branch(defined, then, refused, r, CARRIER),
      ];
    };
  const defineElement = defineUnstored(
    (fields) => defineTypedArrayElement(object, key, fields),
    "Cannot redefine an element of a typed array",
  );
  const defineCharacter = defineUnstored(
    (fields) => characterTakes(b, instr, object, key, fields),
    "Cannot redefine a character of a String object",
  );
  const define = byStorage(b, instr, object, property, {
    stored: realmDefine,
    element: defineElement,
    character: defineCharacter,
  });
  const proxy: Arm = (r) => b.abort(instr, "ToPropertyDescriptor of a Proxy", r);
  const described = b.kinds.kindsOf(attributes).includes("proxy")
    ? byProxy(
        b,
        instr,
        attributes,
        () => proxy,
        () => define,
        CARRIER,
      )
    : define;
  return unlessUnheldOwnKey(b, instr, b.program, object, property, described);
};

/** Whether `key` is the string "length", into `result`. */
function isLengthKey(b: ObjectStaticBuilders, key: IrValueId, result: IrValueId): IrInstr[] {
  const length = namedKey(b, "length");
  return [...length.instrs, realmCall("js.object.same-value", [key, length.key], result)];
}

/** Whether the `length` of `array` is writable, so that it takes any new element (§10.4.2.1). */
const arrayGrows =
  (b: ObjectStaticBuilders, instr: IrInstr, array: IrValueId): Arm =>
  (result) => {
    const [length, own] = [namedKey(b, "length"), b.fresh()];
    return [
      ...length.instrs,
      realmCall("js.object.own-descriptor", [array, length.key], own),
      ...descriptorFlag(b, instr, own, "writable", result),
    ];
  };

/**
 * [[DefineOwnProperty]](`key`, `fields`) of an object that is no proxy, its Boolean boxed; `operand` is the value the key
 * was converted from. `fields` is ToPropertyDescriptor's answer ({@link toPropertyDescriptor}), read before the object
 * is asked anything, as a getter of the attributes may change the object. (#8902) A new property of an object that is
 * not extensible is `false`, and what the object does not store has its own steps ({@link byStorage}).
 */
export const ordinaryDefine = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  fields: IrValueId,
  operand: IrValueId = key,
): Arm => {
  const boxed =
    (done: Arm): Arm =>
    (r) =>
      boxedBoolean(b, instr, done, r);
  const property = { key, known: constantArgumentOf(b.definitions, operand) };
  const define: Arm = (r) => {
    const [extensible, fixed, descriptor, absent, refused] = Array.from({ length: 5 }, b.fresh);
    const possible = definePossible(b, instr, [object, key, fields], { descriptor, absent });
    return [
      realmCall("js.object.is-extensible", [object], extensible),
      { kind: "unary", op: "i32.eqz", rand: extensible, result: fixed, resultType: BOOLEAN },
      realmCall("js.object.own-descriptor", [object, key], descriptor),
      ...b.kindTest(instr, "undefined", descriptor, absent),
      { kind: "binary", op: "i32.and", lhs: absent, rhs: fixed, result: refused, resultType: BOOLEAN },
      b.branch(refused, (s) => [booleanConst(false, s)], possible, r, BOOLEAN),
    ];
  };
  const element = boxed(defineTypedArrayElement(object, key, fields));
  const character = boxed(characterTakes(b, instr, object, key, fields));
  const defined = byStorage(b, instr, object, property, { stored: boxed(define), element, character });
  return unlessUnheldOwnKey(b, instr, b.program, object, property, defined);
};

/**
 * The define of {@link ordinaryDefine} where the object's own property `key`, whose descriptor object is `descriptor`,
 * exists or may be added. The realm's define throws where the operation fails, so it runs only where it cannot; an
 * array's `length` has a define that answers (#8559). A new property of an array whose `length` is read-only is the
 * run-time abort.
 */
const definePossible =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    [object, key, fields]: readonly [IrValueId, IrValueId, IrValueId],
    { descriptor, absent }: { readonly descriptor: IrValueId; readonly absent: IrValueId },
  ): Arm =>
  (r) => {
    const [array, isLength] = [b.fresh(), b.fresh()];
    const isArray = (kind: CarrierKind, s: IrValueId) => arrayBrandOfKind(b, object, kind)(s);
    const define: Arm = (s) => [realmCall("js.object.descriptor-define", [object, key, fields]), booleanConst(true, s)];
    const where =
      (allowed: Arm, otherwise: Arm): Arm =>
      (s) => {
        const allows = b.fresh();
        return [...allowed(allows), b.branch(allows, define, otherwise, s, BOOLEAN)];
      };
    const isExport: Arm | undefined =
      b.program.objects.moduleNamespaces && ((s) => [realmCall("js.object.is-export", [object, key], s)]);
    const change = where(allowsChange(b, instr, descriptor, fields, isExport), (s) => [booleanConst(false, s)]);
    const readOnlyLength: Arm = (s) =>
      b.abortAs(instr, "Reflect.defineProperty of a new property of an array whose length is read-only", s, BOOLEAN);
    const add: Arm = (s) => [b.branch(array, where(arrayGrows(b, instr, object), readOnlyLength), define, s, BOOLEAN)];
    const other: Arm = (s) => [b.branch(absent, add, change, s, BOOLEAN)];
    const defineLength: Arm = (s) => [realmCall("js.object.reflect-array-length", [object, key, fields], s)];
    return [
      ...b.kindChain(instr, object, array, isArray, b.kinds.kindsOf(object), BOOLEAN),
      b.branch(
        array,
        (s) => isLengthKey(b, key, s),
        (s) => [booleanConst(false, s)],
        isLength,
        BOOLEAN,
      ),
      b.branch(isLength, defineLength, other, r, BOOLEAN),
    ];
  };

/** ToPropertyDescriptor's TypeError message for a value that is no object. */
export const TO_PROPERTY_DESCRIPTOR = "Property description must be an object";

/**
 * (#8166) ToPropertyDescriptor's check of `attributes` before `then`: the TypeError where it is no object (the kind
 * chain's abort where it is a proxy).
 */
export const describedBy =
  (b: ObjectStaticBuilders, instr: IrInstr, attributes: IrValueId, then: Arm): Arm =>
  (result) =>
    b.splitKinds(
      instr,
      attributes,
      (kind) => IS_OBJECT[kind],
      then,
      () => (r) => typeErrorAnswer(b, instr, TO_PROPERTY_DESCRIPTOR, r),
      result,
      CARRIER,
    );
