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
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import {
  hasProperty,
  objectStatic,
  paddedArguments,
  toPropertyKey,
  type ObjectStaticBuilders,
} from "./dynamic-object-statics.js";
import { reflectConstruct } from "./dynamic-function-operations.js";
import { callWithList, withArgumentList } from "./dynamic-function-methods.js";
import { getNamed, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, objectKinds } from "./dynamic-value-kinds.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";
import { constantArgumentOf } from "./dynamic-member-access.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
/** A function's steps after its first argument proved an object: the call's arguments, padded to its `length`. */
type Steps = (b: ObjectStaticBuilders, call: BuiltinCall, args: readonly IrValueId[], result: IrValueId) => IrInstr[];

/**
 * `steps` over the call's arguments padded to the function's `length`, where the first is an object (`target`, of the
 * first's object kinds alone), else the TypeError every Reflect function throws first for a target that is no object.
 */
const onTarget =
  (name: NativeReflectMethod, steps: Steps): Algorithm =>
  (b, call, result) => {
    const { instr } = call;
    const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS[name].length);
    const [first, ...rest] = padded.values as [IrValueId, ...IrValueId[]];
    const target = b.fresh();
    b.kinds.learn(target, objectKinds(b.kinds.kindsOf(first)));
    return [
      ...padded.instrs,
      ...b.splitKinds(
        instr,
        first,
        (kind) => IS_OBJECT[kind],
        (r) => [carried(first, target), ...steps(b, call, [target, ...rest], r)],
        () => (r) => typeErrorAnswer(b, instr, `Reflect.${name} called on non-object`, r),
        result,
        CARRIER,
      ),
    ];
  };

/** The `Object` static of the same name, whose answer for an object target is Reflect's. */
const asObjectStatic = (name: "getOwnPropertyDescriptor" | "getPrototypeOf" | "isExtensible"): Algorithm =>
  onTarget(name, (b, call, args, r) => objectStatic(b, call.instr, name, args, r));

/**
 * §28.1.3 Reflect.defineProperty: ToPropertyKey, ToPropertyDescriptor and [[DefineOwnProperty]], answering `true`.
 * The realm's define throws where the operation fails, so where it could answer `false` (a target that is not
 * extensible or is an array, or an own property that is not configurable) the call is the run-time abort.
 */
const defineProperty: Steps = (b, { instr }, [target, key, attributes], result) => {
  const property = b.fresh();
  const define: Arm = (r) => {
    const [extensible, array, ordinary, descriptor, absent, open, both, certain] = Array.from({ length: 8 }, b.fresh);
    const configurable = (s: IrValueId): IrInstr[] => {
      const value = b.fresh();
      const read = getNamed(b, descriptor, "configurable", value);
      return [...read.instrs, read.get, b.intrinsic(instr, "js.value.to_boolean", [value], s)];
    };
    return [
      realmCall("js.object.is-extensible", [target], extensible),
      ...b.selectorCall("js.object.has-brand", [target], REALM_BRAND.array, array),
      { kind: "unary", op: "i32.eqz", rand: array, result: ordinary, resultType: BOOLEAN },
      realmCall("js.object.own-descriptor", [target, property], descriptor),
      ...b.kindTest(instr, "undefined", descriptor, absent),
      b.branch(absent, (s) => [booleanConst(true, s)], configurable, open, BOOLEAN),
      { kind: "binary", op: "i32.and", lhs: extensible, rhs: ordinary, result: both, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: both, rhs: open, result: certain, resultType: BOOLEAN },
      b.branch(
        certain,
        (s) => [
          realmCall("js.object.descriptor-define", [target, property, attributes!]),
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
    attributes!,
    (kind) => IS_OBJECT[kind],
    unlessUnheldOwnKey(b, instr, b.program, target, constantArgumentOf(b.definitions, key!), define, property),
    () => (r) => typeErrorAnswer(b, instr, "Property description must be an object", r),
    result,
    CARRIER,
  );
  return [...toPropertyKey(b, instr, key!, property), ...described];
};

/** The functions the Prepared path answers, by name. */
export const REFLECT_ALGORITHMS: Readonly<Record<NativeReflectMethod, Algorithm>> = {
  // §28.1.1: IsCallable(target), then CreateListFromArrayLike(argumentsList) (an `undefined` list too is its
  // TypeError) and Call; a call needs the dispatcher, which a program without a source function lacks.
  apply: (b, call, result) => {
    const { instr } = call;
    const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS.apply.length);
    const [target, thisArgument, list] = padded.values as [IrValueId, IrValueId, IrValueId];
    const arm = (kind: string, r: IrValueId): IrInstr[] =>
      kind !== "function"
        ? typeErrorAnswer(b, instr, "Reflect.apply target is not callable", r)
        : b.program.objects.functions
          ? withArgumentList(b, instr, list, false, callWithList(target, thisArgument))(r)
          : b.abort(instr, "Reflect.apply of a built-in function the realm holds", r);
    return [...padded.instrs, ...b.kindChain(instr, target, result, arm, b.kinds.kindsOf(target), CARRIER)];
  },
  // §28.1.2: newTarget is the target where the call passes none.
  construct: (b, call, result) => {
    const { instr } = call;
    const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS.construct.length);
    const [target, list] = padded.values as [IrValueId, IrValueId];
    const builders = { ...b, objects: objectKinds(b.admitted) };
    return [
      ...padded.instrs,
      ...reflectConstruct(
        builders,
        instr,
        target,
        call.args[2],
        (then) => withArgumentList(b, instr, list, false, then),
        result,
      ),
    ];
  },
  defineProperty: onTarget("defineProperty", defineProperty),
  getOwnPropertyDescriptor: asObjectStatic("getOwnPropertyDescriptor"),
  getPrototypeOf: asObjectStatic("getPrototypeOf"),
  // §28.1.9: HasProperty, as the `in` operator's (the target is an object here, so its TypeError is unreachable).
  has: onTarget("has", (b, { instr }, [target, key], r) =>
    boxedBoolean(b, instr, (s) => hasProperty(b, instr, target!, key!, "Reflect.has called on non-object", s), r),
  ),
  isExtensible: asObjectStatic("isExtensible"),
  // §28.1.12: an ordinary object's [[PreventExtensions]] always answers `true`.
  preventExtensions: onTarget("preventExtensions", (b, { instr }, [target], r) =>
    boxedBoolean(b, instr, (s) => [realmCall("js.object.prevent-extensions", [target!], s)], r),
  ),
};
