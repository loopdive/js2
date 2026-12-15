// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7979) §28.1 The Reflect functions the Prepared path answers, as algorithms of the realm's plain object
 * (`REALM_OBJECT_ALGORITHMS`, `dynamic-prototype-methods.ts`). Each requires its target to be an object (a TypeError,
 * never ToObject) and then runs the operation the realm's other built-ins already run over it: the `Object` statics'
 * algorithms for the descriptor, prototype and extensibility queries (`objectStatic`), the `in` operator's
 * HasProperty, Function.prototype.apply's argument list and call, and `new`'s [[Construct]]. Where Reflect answers the
 * operation's Boolean and the realm's operation throws instead (`js.object.descriptor-define`), a case that could
 * answer `false` is the run-time abort. The functions that are not native (`REFLECT_METHODS`) have no algorithm here:
 * a call of one is the realm's named abort.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REFLECT_METHODS, type NativeReflectMethod } from "../../shared/contracts/reflect-methods.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import {
  hasProperty,
  objectStatic,
  paddedArguments,
  toPropertyKey,
  type ObjectStaticBuilders,
} from "./dynamic-object-statics.js";
import { reflectConstruct } from "./dynamic-function-operations.js";
import { callWithList, withArgumentList } from "./dynamic-function-methods.js";
import { argumentCount, getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { numberConst } from "./dynamic-value-types.js";
import { IS_OBJECT, objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";
import { constantArgumentOf } from "./dynamic-member-access.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
/**
 * A function's steps after its first argument proved an object (`target`): the call's other arguments, padded to the
 * function's `length`.
 */
type Steps = (
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  target: IrValueId,
  operands: readonly IrValueId[],
  result: IrValueId,
) => IrInstr[];

/**
 * `steps` over the call's arguments padded to the function's `length`, where the first is an object (`target`, of the
 * first's object kinds alone), else the TypeError every Reflect function throws first for a target that is no object.
 */
const onTarget =
  (name: NativeReflectMethod, steps: Steps): Algorithm =>
  (b, call, result) => {
    const { instr } = call;
    const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS[name].length);
    const [first, ...operands] = padded.values as [IrValueId, ...IrValueId[]];
    const target = b.fresh();
    b.kinds.learn(target, objectKinds(b.kinds.kindsOf(first)));
    return [
      ...padded.instrs,
      ...b.splitKinds(
        instr,
        first,
        (kind) => IS_OBJECT[kind],
        (r) => [carried(first, target), ...steps(b, call, target, operands, r)],
        () => (r) => typeErrorAnswer(b, instr, `Reflect.${name} called on non-object`, r),
        result,
        CARRIER,
      ),
    ];
  };

/** The `Object` static of the same name, whose answer for an object target is Reflect's. */
const asObjectStatic = (name: "getOwnPropertyDescriptor" | "getPrototypeOf" | "isExtensible"): Algorithm =>
  onTarget(name, (b, call, target, operands, r) => objectStatic(b, call.instr, name, [target, ...operands], r));

/**
 * §28.1.1 Reflect.apply: IsCallable(target), then CreateListFromArrayLike(argumentsList) (an `undefined` list too is
 * its TypeError) and Call; a call needs the dispatcher, which a program without a source function lacks.
 */
const apply: Algorithm = (b, call, result) => {
  const { instr } = call;
  const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS.apply.length);
  const [target, thisArgument, list] = padded.values as [IrValueId, IrValueId, IrValueId];
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    kind !== "function"
      ? typeErrorAnswer(b, instr, "Reflect.apply target is not callable", r)
      : b.program.objects.functions
        ? withArgumentList(b, instr, list, false, callWithList(target, thisArgument))(r)
        : b.abort(instr, "Reflect.apply of a built-in function the realm holds", r);
  return [...padded.instrs, ...b.kindChain(instr, target, result, arm, b.kinds.kindsOf(target), CARRIER)];
};

/**
 * §28.1.2 Reflect.construct: newTarget is the target where the call passes none. A call through a value
 * (`dynamic-builtin-call.ts`) reads its third argument whether or not the call passed one, so there the argument
 * count tells.
 */
const construct: Algorithm = (b, call, result) => {
  const { instr, argumentVector } = call;
  const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS.construct.length);
  const [target, list] = padded.values as [IrValueId, IrValueId];
  const withList = (then: (list: IrValueId) => Arm) => withArgumentList(b, instr, list, false, then);
  const constructWith =
    (newTarget: IrValueId | undefined): Arm =>
    (r) =>
      reflectConstruct(b.functionOperations, instr, target, newTarget, withList, r);
  const newTarget = call.args[2];
  if (argumentVector === undefined || newTarget === undefined)
    return [...padded.instrs, ...constructWith(newTarget)(result)];
  b.kinds.learn(result, b.functionOperations.objects);
  const [count, two, passed] = Array.from({ length: 3 }, b.fresh);
  return [
    ...padded.instrs,
    argumentCount(argumentVector, count),
    numberConst(2, two),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: two, result: passed, resultType: BOOLEAN },
    b.branch(passed, constructWith(newTarget), constructWith(undefined), result, CARRIER),
  ];
};

/**
 * §28.1.3 Reflect.defineProperty: ToPropertyKey, ToPropertyDescriptor and [[DefineOwnProperty]], answering `true`.
 * The realm's define throws where the operation fails, so where it could answer `false` (a target that is not
 * extensible or is an array, or an own property that is not configurable) the call is the run-time abort.
 */
const defineProperty: Steps = (b, { instr }, target, operands, result) => {
  const [key, attributes] = operands as [IrValueId, IrValueId];
  const property = b.fresh();
  const define: Arm = (r) => {
    const [extensible, array, ordinary, descriptor, absent, open, both, certain] = Array.from({ length: 8 }, b.fresh);
    const configurable = (s: IrValueId): IrInstr[] => {
      const value = b.fresh();
      const read = getNamed(b, descriptor, "configurable", value);
      return [...read.instrs, read.get, b.intrinsic(instr, "js.value.to_boolean", [value], s)];
    };
    const isArray = (kind: CarrierKind, s: IrValueId) => arrayBrandOfKind(b, target, kind)(s);
    return [
      realmCall("js.object.is-extensible", [target], extensible),
      ...b.kindChain(instr, target, array, isArray, b.kinds.kindsOf(target), BOOLEAN),
      { kind: "unary", op: "i32.eqz", rand: array, result: ordinary, resultType: BOOLEAN },
      realmCall("js.object.own-descriptor", [target, property], descriptor),
      ...b.kindTest(instr, "undefined", descriptor, absent),
      b.branch(absent, (s) => [booleanConst(true, s)], configurable, open, BOOLEAN),
      { kind: "binary", op: "i32.and", lhs: extensible, rhs: ordinary, result: both, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: both, rhs: open, result: certain, resultType: BOOLEAN },
      b.branch(
        certain,
        (s) => [
          realmCall("js.object.descriptor-define", [target, property, attributes]),
          ...boxedBoolean(b, instr, (t) => [booleanConst(true, t)], s),
        ],
        (s) => b.abort(instr, "Reflect.defineProperty where [[DefineOwnProperty]] may answer false", s),
        r,
        CARRIER,
      ),
    ];
  };
  const described = b.splitKinds(
    instr,
    attributes,
    (kind) => IS_OBJECT[kind],
    unlessUnheldOwnKey(b, instr, b.program, target, constantArgumentOf(b.definitions, key), define, property),
    () => (r) => typeErrorAnswer(b, instr, "Property description must be an object", r),
    result,
    CARRIER,
  );
  return [...toPropertyKey(b, instr, key, property), ...described];
};

/** §28.1.8 Reflect.has: the `in` operator's HasProperty. */
const has: Steps = (b, { instr }, target, [key], r) =>
  boxedBoolean(b, instr, (s) => hasProperty(b, instr, target, key as IrValueId, s), r);

/** §28.1.11 Reflect.preventExtensions: an ordinary object's [[PreventExtensions]] always answers `true`. */
const preventExtensions: Steps = (b, { instr }, target, _operands, r) =>
  boxedBoolean(b, instr, (s) => [realmCall("js.object.prevent-extensions", [target], s)], r);

/** The functions the Prepared path answers, by name. */
export const REFLECT_ALGORITHMS: Readonly<Record<NativeReflectMethod, Algorithm>> = {
  apply,
  construct,
  defineProperty: onTarget("defineProperty", defineProperty),
  getOwnPropertyDescriptor: asObjectStatic("getOwnPropertyDescriptor"),
  getPrototypeOf: asObjectStatic("getPrototypeOf"),
  has: onTarget("has", has),
  isExtensible: asObjectStatic("isExtensible"),
  preventExtensions: onTarget("preventExtensions", preventExtensions),
};
