// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7979) §28.1 The Reflect functions the Prepared path answers, as algorithms of the realm's plain object
 * (`REALM_OBJECT_ALGORITHMS`, `dynamic-prototype-methods.ts`). Each requires its target to be an object (a TypeError,
 * never ToObject) and then runs the operation the realm's other built-ins already run over it: the `Object` statics'
 * algorithms for the descriptor, prototype and extensibility queries (`objectStatic`), the `in` operator's
 * HasProperty, Function.prototype.apply's argument list and call, `new`'s [[Construct]], (#8005) the member access of
 * a computed key (`computedMemberAccess`: [[Get]], [[Set]], [[Delete]]) and the realm's own-key list. Where Reflect
 * answers the operation's Boolean and the realm's operation throws instead (`js.object.descriptor-define`), a case
 * that could answer `false` is the run-time abort except for array length. The functions that are not native (`REFLECT_METHODS`) have no
 * algorithm here: a call of one is the realm's named abort.
 */
import { withTypedArrayTarget } from "./dynamic-typed-array.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REFLECT_METHODS, type NativeReflectMethod } from "../../shared/contracts/reflect-methods.js";
import { PROXY_TRAPS, type ProxyTrap } from "../../shared/contracts/proxy.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import {
  describedBy,
  hasProperty,
  objectStatic,
  ordinaryDefine,
  paddedArguments,
  toPropertyKey,
  withProxies,
  type ObjectStaticBuilders,
} from "./dynamic-object-statics.js";
import { ordinarySetPrototype, withPrototype } from "./dynamic-set-prototype.js";
import { reflectConstruct } from "./dynamic-function-operations.js";
import { withArgumentList } from "./dynamic-function-methods.js";
import { argumentCount, callWithList, namedKey, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, type Arm } from "./dynamic-value-chains.js";
import { numberConst } from "./dynamic-value-types.js";
import { IS_OBJECT, objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";
import { proxyInvoke } from "./dynamic-proxy-invocation.js";
import { proxyKeyList } from "./proxy-key-lists.js";
import { ownKeyList } from "./own-property-guards.js";
import { computedMemberAccess, type ProxyArms } from "./dynamic-member-access.js";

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
 * (#8039) A proxy target reaches the steps of a function named as the trap of the internal method it runs
 * (`PROXY_TRAPS`), which the member access, HasProperty and (#8158) the `Object` statics answer; any other's is the
 * abort.
 */
const onTarget =
  (name: NativeReflectMethod, steps: Steps): Algorithm =>
  (b, call, result) => {
    const { instr } = call;
    const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS[name].length);
    const [first, ...operands] = padded.values as [IrValueId, ...IrValueId[]];
    const target = b.fresh();
    b.kinds.learn(target, objectKinds(b.kinds.kindsOf(first)));
    const { splitKinds } = PROXY_TRAPS.includes(name as ProxyTrap) ? b.answeringProxies : b;
    return [
      ...padded.instrs,
      ...splitKinds(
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
  return [
    ...padded.instrs,
    ...b.answeringProxies.kindChain(
      instr,
      target,
      result,
      (kind, r) =>
        kind === "proxy" ? proxyInvoke(b, instr, target, [], thisArgument, { arrayLike: list })(r) : arm(kind, r),
      b.kinds.kindsOf(target),
      CARRIER,
    ),
  ];
};

/**
 * `then` with the call's optional argument at `index` past the function's `length`, or with none where the call
 * passes none. A call through a value (`dynamic-builtin-call.ts`) reads every argument whether or not the call passed
 * it, so there the argument count tells.
 */
function withOptional(
  b: ObjectStaticBuilders,
  { argumentVector, args }: BuiltinCall,
  index: number,
  then: (value: IrValueId | undefined) => Arm,
  result: IrValueId,
): IrInstr[] {
  const value = args[index];
  if (argumentVector === undefined || value === undefined) return then(value)(result);
  const [count, bound, passed] = Array.from({ length: 3 }, b.fresh);
  return [
    argumentCount(argumentVector, count),
    numberConst(index, bound),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: bound, result: passed, resultType: BOOLEAN },
    b.branch(passed, then(value), then(undefined), result, CARRIER),
  ];
}

/** §28.1.2 steps 1–6 over `list`, an array-like: newTarget is the target where none is given. */
function constructOverArrayLike(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  list: IrValueId,
  newTarget: IrValueId | undefined,
): Arm {
  const withList = (then: (list: IrValueId) => Arm) => withArgumentList(b, instr, list, false, then);
  const otherwise: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      target,
      (kind) => kind === "proxy",
      (s) => proxyInvoke(b, instr, target, [], undefined, { arrayLike: list, newTarget })(s),
      () => (s) => reflectConstruct(b.functionOperations, instr, target, newTarget, withList, s),
      r,
      CARRIER,
    );
  return withTypedArrayTarget(b, instr, target, newTarget, withList, otherwise);
}

/** §28.1.2 Reflect.construct. */
const construct: Algorithm = (b, call, result) => {
  const { instr } = call;
  const padded = paddedArguments(b, instr, call.args, REFLECT_METHODS.construct.length);
  const [target, list] = padded.values as [IrValueId, IrValueId];
  b.kinds.learn(result, b.functionOperations.objects);
  const dispatch = (newTarget: IrValueId | undefined) => constructOverArrayLike(b, instr, target, list, newTarget);
  return [...padded.instrs, ...withOptional(b, call, 2, dispatch, result)];
};

/**
 * (#8337) `__ir_construct_spread(callee, arguments)`: `new` (§13.3.5.1.1) after its operands, where an argument is a
 * spread. The Array is the site's own, so reading it as a list is not observable.
 */
export function constructSpread(b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const [callee, args] = instr.args as readonly [IrValueId, IrValueId];
  b.kinds.learn(instr.result!, b.functionOperations.objects);
  return constructOverArrayLike(b, instr, callee, args, undefined)(instr.result!);
}

/**
 * §28.1.3 Reflect.defineProperty: ToPropertyKey, ToPropertyDescriptor and [[DefineOwnProperty]], its Boolean
 * answered ({@link ordinaryDefine}); (#8166) a proxy's is its trap's.
 */
const defineProperty: Steps = (b, { instr }, target, operands, result) => {
  const [key, attributes] = operands as [IrValueId, IrValueId];
  const property = b.fresh();
  const defined: Arm = (s) => boxedBoolean(b, instr, (t) => [booleanConst(true, t)], s);
  const ordinary = (object: IrValueId): Arm => {
    const arrayResult: Arm = (r) => {
      const length = namedKey(b, "length"),
        same = b.fresh();
      return [
        ...length.instrs,
        realmCall("js.object.same-value", [property, length.key], same),
        b.branch(
          same,
          (s) =>
            boxedBoolean(
              b,
              instr,
              (t) => [realmCall("js.object.reflect-array-length", [object, property, attributes], t)],
              s,
            ),
          (s) => b.abort(instr, "Reflect.defineProperty where [[DefineOwnProperty]] may answer false", s),
          r,
          CARRIER,
        ),
      ];
    };
    return describedBy(
      b,
      instr,
      attributes,
      ordinaryDefine(b, instr, object, property, attributes, defined, key, arrayResult),
    );
  };
  const proxied =
    (proxies: ProxyArms, proxy: IrValueId): Arm =>
    (r) =>
      boxedBoolean(
        b,
        instr,
        (s) => proxies.internal(instr, "defineProperty", proxy, [property, attributes, "answer"], s),
        r,
      );
  return [
    ...toPropertyKey(b, instr, key, property),
    ...withProxies(b, instr, target, proxied, ordinary, CARRIER)(result),
  ];
};

/** §28.1.4 Reflect.deleteProperty: [[Delete]] (`computedMemberAccess`, the sloppy `delete`'s), its Boolean answered. */
const deleteProperty: Steps = (b, { instr }, target, [key], r) =>
  boxedBoolean(
    b,
    instr,
    (s) =>
      computedMemberAccess(
        b.memberAccess,
        { instr, recv: target, key: key as IrValueId, mode: { kind: "delete", strict: false } },
        s,
      ),
    r,
  );

/** §28.1.5 Reflect.get: [[Get]] (`computedMemberAccess`) with the Receiver, the target where the call passes none. */
const get: Steps = (b, call, target, [key], result) =>
  withOptional(
    b,
    call,
    2,
    (receiver) => (r) =>
      computedMemberAccess(
        b.memberAccess,
        { instr: call.instr, recv: target, key: key as IrValueId, mode: { kind: "read", receiver } },
        r,
      ),
    result,
  );

/**
 * §28.1.12 Reflect.set: [[Set]] (`computedMemberAccess`), its Boolean answered. The realm's OrdinarySet looks for the
 * own property on the object it walks, so a Receiver other than the target is the run-time abort.
 */
const set: Steps = (b, call, target, operands, result) => {
  const { instr } = call;
  const [key, value] = operands as [IrValueId, IrValueId];
  const write: Arm = (r) =>
    boxedBoolean(
      b,
      instr,
      (s) =>
        computedMemberAccess(
          b.memberAccess,
          { instr, recv: target, key, mode: { kind: "write", value, failure: "answer" } },
          s,
        ),
      r,
    );
  const withReceiver =
    (receiver: IrValueId): Arm =>
    (r) => {
      const same = b.fresh();
      return [
        b.intrinsic(instr, "js.value.strict_eq", [receiver, target], same),
        b.branch(
          same,
          write,
          (s) => b.abort(instr, "Reflect.set with a receiver other than its target", s),
          r,
          CARRIER,
        ),
      ];
    };
  return withOptional(b, call, 3, (receiver) => (receiver === undefined ? write : withReceiver(receiver)), result);
};

/** §28.1.8 Reflect.has: the `in` operator's HasProperty. */
const has: Steps = (b, { instr }, target, [key], r) =>
  boxedBoolean(b, instr, (s) => hasProperty(b, instr, target, key as IrValueId, s), r);

/**
 * §28.1.10 Reflect.ownKeys: [[OwnPropertyKeys]] as a realm array, Symbols included; the realm's list refuses a held
 * built-in whose own keys it does not hold all of, as `Object.getOwnPropertyNames`'s; (#8676) a proxy's is its trap's.
 */
const ownKeys: Steps = (b, { instr }, target, _operands, r) =>
  withProxies(
    b,
    instr,
    target,
    (proxies, proxy) => proxyKeyList(b, instr, proxies, proxy, "js.object.own-keys"),
    (object) => ownKeyList(b, instr, b.program, object, "js.object.own-keys"),
    CARRIER,
  )(r);

/**
 * §28.1.11 Reflect.preventExtensions: an ordinary object's [[PreventExtensions]] always answers `true`; (#8158) a
 * proxy's is its trap's.
 */
const preventExtensions: Steps = (b, { instr }, target, _operands, r) =>
  boxedBoolean(
    b,
    instr,
    withProxies(
      b,
      instr,
      target,
      (proxies, proxy) => (s) => proxies.internal(instr, "preventExtensions", proxy, [], s),
      (object) => (s) => [realmCall("js.object.prevent-extensions", [object], s)],
      BOOLEAN,
    ),
    r,
  );

/** The functions the Prepared path answers, by name. */
export const REFLECT_ALGORITHMS: Readonly<Record<NativeReflectMethod, Algorithm>> = {
  apply,
  construct,
  defineProperty: onTarget("defineProperty", defineProperty),
  deleteProperty: onTarget("deleteProperty", deleteProperty),
  get: onTarget("get", get),
  getOwnPropertyDescriptor: asObjectStatic("getOwnPropertyDescriptor"),
  getPrototypeOf: asObjectStatic("getPrototypeOf"),
  has: onTarget("has", has),
  isExtensible: asObjectStatic("isExtensible"),
  ownKeys: onTarget("ownKeys", ownKeys),
  preventExtensions: onTarget("preventExtensions", preventExtensions),
  set: onTarget("set", set),
  setPrototypeOf: onTarget("setPrototypeOf", (b, { instr }, target, operands, r) => {
    const proto = operands[0]!;
    return withPrototype(b, instr, proto, (s) =>
      boxedBoolean(
        b,
        instr,
        withProxies(
          b,
          instr,
          target,
          (proxies, proxy) => (t) => proxies.internal(instr, "setPrototypeOf", proxy, [proto], t),
          (object) => ordinarySetPrototype(b, instr, object, proto),
          BOOLEAN,
        ),
        s,
      ),
    )(r);
  }),
};
