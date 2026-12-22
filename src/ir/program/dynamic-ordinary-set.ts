// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8559) §10.1.9 OrdinarySet with any Receiver. The realm's `js.object.set` answers it where the Receiver is the
 * object itself; another one (a proxy that forwards, Reflect.set's fourth argument) keeps the property found on the
 * object's chain apart from the one stored on the Receiver.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { branded } from "./dynamic-builtin-methods.js";
import { descriptorFlag, ownDescriptor } from "./dynamic-descriptor-objects.js";
import { withProxies, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { sharedObjectOperation } from "./dynamic-object-operations.js";
import { callbackCall, getNamed, namedKey, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily } from "./dynamic-value-kinds.js";
import { numberConst } from "./dynamic-value-types.js";

/** The object (no proxy), the property key, the value and the Receiver. */
export type OrdinarySetOperands = readonly [IrValueId, IrValueId, IrValueId, IrValueId];

const answers =
  (answer: boolean): Arm =>
  (r) => [booleanConst(answer, r)];

/** The descriptor object of `fields`, into `result`. */
function descriptorObject(
  b: ObjectStaticBuilders,
  fields: readonly (readonly [name: string, value: IrValueId])[],
  result: IrValueId,
): IrInstr[] {
  const word = b.fresh();
  return [
    realmCall("js.object.create-null", [], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...fields.flatMap(([name, value]) => {
      const { key, instrs } = namedKey(b, name);
      return [...instrs, realmCall("js.object.define-data", [result, key, value, word])];
    }),
  ];
}

/** The attributes of CreateDataProperty(`value`), into `result`. */
function newDataProperty(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const on = b.fresh();
  const flags = ["writable", "enumerable", "configurable"].map((name) => [name, on] as const);
  return [...boxedBoolean(b, instr, answers(true), on), ...descriptorObject(b, [["value", value], ...flags], result)];
}

/** Whether the own property `own` takes a value (into `result`): it is `absent`, or a writable data property. */
const takesValue = (b: ObjectStaticBuilders, instr: IrInstr, own: IrValueId, absent: IrValueId, result: IrValueId) => [
  ...b.kindTest(instr, "undefined", own, absent),
  b.branch(absent, answers(true), (r) => descriptorFlag(b, instr, own, "writable", r), result, BOOLEAN),
];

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
            (s) => newDataProperty(b, instr, value, s),
            (s) => descriptorObject(b, [["value", value]], s),
            attributes,
            CARRIER,
          ),
          ...proxies.internal(instr, "defineProperty", proxy, [key, attributes, "answer"], r),
        ];
      },
    );
  // [[DefineOwnProperty]] of an ordinary Receiver is the realm's OrdinarySet on it below an object that holds nothing.
  const onOrdinary = (object: IrValueId): Arm =>
    whereTaken(
      ownDescriptor(b, instr, object, key, (descriptor) => (r) => [carried(descriptor, r)]),
      () => (r) => {
        const nothing = b.fresh();
        return [
          realmCall("js.object.create-null", [], nothing),
          realmCall("js.object.set", [nothing, key, value, object], r),
        ];
      },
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
    const read = getNamed(b, own, "set", setter);
    const call: Arm = (r) => [
      ...callbackCall(b, instr, "[[Set]]", setter, receiver, [value], b.fresh()),
      booleanConst(true, r),
    ];
    return [
      ...read.instrs,
      read.get,
      ...b.kindTest(instr, "undefined", setter, missing),
      b.branch(missing, answers(false), call, result, BOOLEAN),
    ];
  };

/**
 * §10.1.9.2 OrdinarySetWithOwnDescriptor where the Receiver is not the object: without an own property the parent's
 * [[Set]], or (without a parent) as for a writable data property.
 */
const setOnOther =
  (b: ObjectStaticBuilders, instr: IrInstr, operands: OrdinarySetOperands): Arm =>
  (result) => {
    const [object, key, value, receiver] = operands;
    const [own, absent, takes, parent, last] = Array.from({ length: 5 }, b.fresh);
    const settled: Arm = (r) => [
      b.branch(takes, storeOnReceiver(b, instr, operands), callSetter(b, instr, own, operands), r, BOOLEAN),
    ];
    return [
      realmCall("js.object.own-descriptor", [object, key], own),
      ...takesValue(b, instr, own, absent, takes),
      b.branch(
        absent,
        (r) => [realmCall("js.object.get-prototype-of", [object], r)],
        (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
        parent,
        CARRIER,
      ),
      ...b.anyKind(instr, ["undefined", "null"], parent, last),
      b.branch(
        last,
        settled,
        (r) => [sharedObjectOperation("set", [parent, key, value, receiver], r)],
        result,
        BOOLEAN,
      ),
    ];
  };

/** §10.1.9 [[Set]] of an object that is no proxy, a Boolean. */
export const ordinarySet =
  (b: ObjectStaticBuilders, instr: IrInstr, operands: OrdinarySetOperands): Arm =>
  (result) => {
    const [object, , , receiver] = operands;
    const same = b.fresh();
    // §10.4.5.5: a TypedArray's numeric keys never reach its chain.
    const typedArray: Arm = (r) => b.abortAs(instr, "[[Set]] of a TypedArray with another Receiver", r, BOOLEAN);
    const other = setOnOther(b, instr, operands);
    return [
      b.intrinsic(instr, "js.value.strict_eq", [object, receiver], same),
      b.branch(
        same,
        (r) => [realmCall("js.object.set", operands, r)],
        holdsFamily(b.program, "typedArray")
          ? branded(b, object, REALM_BRAND.typedArray, typedArray, other, BOOLEAN)
          : other,
        result,
        BOOLEAN,
      ),
    ];
  };
