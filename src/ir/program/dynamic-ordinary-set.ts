// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8559) §10.1.9 OrdinarySet with any Receiver. The realm's `js.object.set` answers it where the Receiver is the
 * object itself; another one (a proxy that forwards, Reflect.set's fourth argument) keeps the property found on the
 * object's chain apart from the one stored on the Receiver.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { whereImmutable } from "./dynamic-array-like.js";
import { dataPropertyAttributes } from "./dynamic-define-property.js";
import { descriptorField, descriptorFlag, ownDescriptor } from "./dynamic-descriptor-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { withProxies } from "./proxy-dispatch.js";
import { convertingSet } from "./dynamic-index-operations.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { sharedObjectOperation, type ObjectOperands } from "./dynamic-object-operations.js";
import { callbackCall, dataObject, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { defineTypedArrayElement, whereTypedArrayElement } from "./typed-array-element-keys.js";

type OrdinarySetOperands = ObjectOperands<"set">;

const answers =
  (answer: boolean): Arm =>
  (r) => [booleanConst(answer, r)];

/**
 * Whether the own property `own` takes a value (into `result`): it is `absent`, or `writable`, as a rule a writable data
 * property.
 */
const takesValue = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  own: IrValueId,
  absent: IrValueId,
  result: IrValueId,
  writable: Arm = (r) => descriptorFlag(b, instr, own, "writable", r),
) => [...b.kindTest(instr, "undefined", own, absent), b.branch(absent, answers(true), writable, result, BOOLEAN)];

/** (#9262) A property that the Receiver would inherit takes a value too where the start made it read-only. */
const isOverridable =
  (b: ObjectStaticBuilders, instr: IrInstr, own: IrValueId, object: IrValueId, key: IrValueId): Arm =>
  (r) => {
    const writable = b.fresh();
    return [
      ...descriptorFlag(b, instr, own, "writable", writable),
      b.branch(writable, answers(true), (s) => [realmCall("js.object.may-override", [object, key], s)], r, BOOLEAN),
    ];
  };

/** Steps 2.b-2.e: the Receiver stores the value as its own data property; `false` where it is no object or refuses. */
function storeOnReceiver(b: ObjectStaticBuilders, instr: IrInstr, operands: OrdinarySetOperands): Arm {
  const [, key, value, receiver] = operands;
  /** `store` where the Receiver's own property, which `read` answers, takes the value. */
  const whereTaken =
    (read: Arm, store: (absent: IrValueId) => Arm): Arm =>
    (r) => {
      const [own, absent, takes] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...read(own),
        ...takesValue(b, instr, own, absent, takes),
        b.branch(takes, store(absent), answers(false), r, BOOLEAN),
      ];
    };
  const onProxy = (proxies: ProxyArms, proxy: IrValueId): Arm =>
    whereTaken(
      (own) => proxies.internal(instr, "getOwnPropertyDescriptor", proxy, [key], own),
      (absent) => (r) => {
        const attributes = b.fresh();
        b.kinds.learn(attributes, ["object"]);
        return [
          b.branch(
            absent,
            (s) => dataPropertyAttributes(b, instr, value, s),
            (s) => dataObject(b, [["value", value]], s, "js.object.create-null"),
            attributes,
            CARRIER,
          ),
          ...proxies.internal(instr, "defineProperty", proxy, [key, attributes, "answer"], r),
        ];
      },
    );
  // [[DefineOwnProperty]] of an ordinary Receiver is the realm's OrdinarySet on it below an object that holds nothing.
  const onOrdinary = (object: IrValueId): Arm =>
    whereTypedArrayElement(
      b,
      object,
      { key, known: undefined },
      () => (r) => {
        // An absent element refuses every descriptor, so the one of an own property ({ [[Value]] }) serves both.
        const attributes = b.fresh();
        return [
          ...dataObject(b, [["value", value]], attributes, "js.object.create-null"),
          ...defineTypedArrayElement(object, key, attributes)(r),
        ];
      },
      whereTaken(
        ownDescriptor(b, instr, object, key, (descriptor) => (r) => [carried(descriptor, r)]),
        () => (r) => {
          const nothing = b.fresh();
          return [
            realmCall("js.object.create-null", [], nothing),
            realmCall("js.object.set", [nothing, key, value, object], r),
          ];
        },
      ),
      BOOLEAN,
    );
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      receiver,
      (kind) => IS_OBJECT[kind],
      withProxies(b, instr, receiver, onProxy, onOrdinary, BOOLEAN),
      () => answers(false),
      r,
      BOOLEAN,
    );
}

/** §10.1.9.2 step 3: an accessor's setter, called on the Receiver; `false` for one without, and a read-only property. */
const callSetter =
  (b: ObjectStaticBuilders, instr: IrInstr, own: IrValueId, [, , value, receiver]: OrdinarySetOperands): Arm =>
  (result) => {
    const [setter, missing] = [b.fresh(), b.fresh()];
    const call: Arm = (r) => [
      ...callbackCall(b, instr, "[[Set]]", setter, receiver, [value], b.fresh()),
      booleanConst(true, r),
    ];
    return [
      ...descriptorField(b, instr, own, "set", setter),
      ...b.kindTest(instr, "undefined", setter, missing),
      b.branch(missing, answers(false), call, result, BOOLEAN),
    ];
  };

/**
 * §10.1.9.2 OrdinarySetWithOwnDescriptor where the Receiver is not the object: without an own property the [[Set]] of
 * `parentOf` the object (`operation`), or (without a parent) as for a writable data property.
 */
export const setOnOther =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    operands: OrdinarySetOperands,
    parentOf: Arm = (r) => [realmCall("js.object.get-prototype-of", [operands[0]], r)],
    operation: "set" | "set-stored" = "set",
  ): Arm =>
  (result) => {
    const [object, key, value, receiver] = operands;
    const [own, absent, takes, parent, last] = Array.from({ length: 5 }, b.fresh);
    const writable = b.memberAccess.freezesBuiltIns ? isOverridable(b, instr, own, object, key) : undefined;
    const settled: Arm = (r) => [
      b.branch(takes, storeOnReceiver(b, instr, operands), callSetter(b, instr, own, operands), r, BOOLEAN),
    ];
    return [
      realmCall("js.object.own-descriptor", [object, key], own),
      ...takesValue(b, instr, own, absent, takes, writable),
      b.branch(absent, parentOf, (r) => [b.intrinsic(instr, "js.value.undefined", [], r)], parent, CARRIER),
      ...b.anyKind(instr, ["undefined", "null"], parent, last),
      b.branch(
        last,
        settled,
        (r) => [sharedObjectOperation(operation, [parent, key, value, receiver], r)],
        result,
        BOOLEAN,
      ),
    ];
  };

/** §10.1.9 [[Set]] of an object that is no proxy, a Boolean. */
export const ordinarySet =
  (b: ObjectStaticBuilders, instr: IrInstr, ...operands: OrdinarySetOperands): Arm =>
  (result) => {
    const [object, key, value, receiver] = operands;
    const same = b.fresh();
    const onItself: Arm = (r) => [realmCall("js.object.set", operands, r)];
    const onOther = setOnOther(b, instr, operands);
    // (#8902) §10.4.5.5: a TypedArray takes the write of an invalid index as done, whatever the Receiver; (#9725) one on
    // an immutable buffer refuses it.
    const ofInvalidIndex = whereImmutable(b, object, answers(false), answers(true));
    const ofElement: Arm = (r) => {
      const valid = b.fresh();
      return [
        ...b.selectorCall("js.object.has-own", [object, key], 0, valid),
        b.branch(valid, onOther, ofInvalidIndex, r, BOOLEAN),
      ];
    };
    const property = { key, known: undefined };
    return [
      b.intrinsic(instr, "js.value.strict_eq", [object, receiver], same),
      b.branch(
        same,
        convertingSet(b.memberAccess, instr, object, property, value, onItself),
        whereTypedArrayElement(b, object, property, () => ofElement, onOther, BOOLEAN),
        result,
        BOOLEAN,
      ),
    ];
  };
