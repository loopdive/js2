// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) §10.5, §28.2: proxies on the Prepared path. `new Proxy(target, handler)` makes the realm's proxy carrier
 * (`proxy-realm-bodies.ts`); a value of the proxy kind reaches only the sites that answer it (`answeringProxies` of
 * the chains): the member access ([[Get]], [[Set]], [[Delete]]), `in` and Reflect's `get`, `set`, `has` and
 * `deleteProperty` ([[HasProperty]]). Each looks up its trap on the handler (GetMethod), calls it and checks the
 * trap's answer against the target's own property (the invariants of §10.5.7-10.5.10), or, without a trap, runs the
 * internal method on the target. Every other operation on a proxy is the chains' named run-time abort, as are a
 * callable target (the proxy would be callable), a target or handler that is itself a proxy, and [[Set]] without a
 * trap (OrdinarySet would define the property on the proxy as its Receiver).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { PROXY_LENGTH, type ProxyTrap } from "../../shared/contracts/proxy.js";
import { hasProperty, paddedArguments, toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  computedMemberAccess,
  type MemberAccessBuilders,
  type MemberSite,
  type ThrowTypeError,
} from "./dynamic-member-access.js";
import {
  callbackCall,
  getNamed,
  realmCall,
  typeErrorAnswer,
  typeErrorThen,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily, objectKinds, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";

type WriteMode = Extract<MemberSite["mode"], { readonly kind: "write" }>;

const NOT_OBJECT = "Cannot create proxy with a non-object as target or handler";

/** §28.2.1.1 Proxy(target, handler): a TypeError without `new`, then ProxyCreate (§10.5.14). */
export function dynamicProxyConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  if (instr.kind !== "dyn.construct") return typeErrorAnswer(b, instr, "Constructor Proxy requires 'new'", result);
  const padded = paddedArguments(b, instr, args, PROXY_LENGTH);
  const [target, handler] = padded.values as [IrValueId, IrValueId];
  const object =
    (value: IrValueId, then: Arm): Arm =>
    (r) =>
      b.answeringProxies.splitKinds(
        instr,
        value,
        (kind) => IS_OBJECT[kind],
        then,
        () => (s) => typeErrorAnswer(b, instr, NOT_OBJECT, s),
        r,
        CARRIER,
      );
  const create: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      target,
      (kind) => kind === "function",
      (s) => b.abort(instr, "a Proxy of a callable target", s),
      () => (s) => [realmCall("js.object.proxy-create", [target, handler], s)],
      r,
      CARRIER,
    );
  b.kinds.learn(result, ["proxy"]);
  return [...padded.instrs, ...object(target, object(handler, create))(result)];
}

/** `then` with `value` as an object that is no proxy, else the run-time abort `reason`. */
function unlessProxy(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  reason: string,
  then: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const object = b.fresh();
  const kinds = b.kinds.kindsOf(value).filter((kind) => kind !== "proxy");
  b.kinds.learn(object, kinds);
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      value,
      (kind) => kind !== "proxy",
      (s) => [carried(value, object), ...then(object)(s)],
      () => (s) => b.abortAs(instr, reason, s, resultType),
      r,
      resultType,
    );
}

/** A proxy's internal method: its trap `trap` called with its arguments, or `forward` on the target without one. */
interface InternalMethod {
  readonly trap: ProxyTrap;
  readonly resultType: IrType;
  /** The trap's answer checked against the target (`target`, no proxy), into `result`. */
  readonly called: (target: IrValueId, answer: IrValueId, result: IrValueId) => IrInstr[];
  /** The trap's arguments after the target. */
  readonly operands: readonly IrValueId[];
  /** The internal method of the target (no proxy). */
  readonly forward: (target: IrValueId) => Arm;
}

/**
 * §10.5.7-10.5.10 steps 1-8: the proxy's handler and target, GetMethod(handler, trap) (a TypeError for a trap that is
 * not callable), and Call(trap, handler, «target, …operands») checked by `called`, or `forward` without a trap.
 */
function internalMethod(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, method: InternalMethod): Arm {
  const { trap: name, resultType } = method;
  const [handler, target] = [b.fresh(), b.fresh()];
  const objects = objectKinds(b.admitted);
  b.kinds.learn(handler, objects);
  b.kinds.learn(target, objects);
  const ordinaryTarget = (then: (target: IrValueId) => Arm): Arm =>
    unlessProxy(b, instr, target, "a Proxy whose target is a Proxy", then, resultType);
  const withTrap = (ordinaryHandler: IrValueId): Arm => {
    const trap = b.fresh();
    const read = getNamed(b, ordinaryHandler, name, trap);
    const byKind: Arm = (r) =>
      b.kindChain(
        instr,
        trap,
        r,
        (kind, s) => {
          if (kind === "undefined" || kind === "null") return ordinaryTarget(method.forward)(s);
          if (kind !== "function")
            return typeErrorThen(
              { ...b, carrier: CARRIER },
              `'${name}' on proxy: trap is not a function`,
              b.unreadAnswer(instr, s, resultType),
            );
          const answer = b.fresh();
          return [
            ...callbackCall(
              b,
              instr,
              `the proxy's ${name} trap`,
              trap,
              ordinaryHandler,
              [target, ...method.operands],
              answer,
            ),
            ...ordinaryTarget((checked) => (t) => method.called(checked, answer, t))(s),
          ];
        },
        b.kinds.kindsOf(trap),
        resultType,
      );
    return (r) => [...read.instrs, read.get, ...byKind(r)];
  };
  return (r) => [
    realmCall("js.object.proxy-handler", [proxy], handler),
    realmCall("js.object.proxy-target", [proxy], target),
    ...unlessProxy(b, instr, handler, "a Proxy whose handler is a Proxy", withTrap, resultType)(r),
  ];
}

/**
 * The invariant check of a trap's answer: `violated` with the target's own property `key` (its descriptor, a
 * non-`undefined` value), the TypeError `'trap' on proxy: …` where it answers true, else nothing. Its value is unread.
 */
function checkTarget(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  trap: ProxyTrap,
  target: IrValueId,
  key: IrValueId,
  violated: (descriptor: IrValueId, result: IrValueId) => IrInstr[],
): IrInstr[] {
  const [descriptor, absent, broken] = [b.fresh(), b.fresh(), b.fresh()];
  const check: Arm = (r) => [
    realmCall("js.object.own-descriptor", [target, key], descriptor),
    ...b.kindTest(instr, "undefined", descriptor, absent),
    b.branch(
      absent,
      (s) => [booleanConst(false, s)],
      (s) => violated(descriptor, s),
      broken,
      BOOLEAN,
    ),
    b.branch(
      broken,
      (s) => typeErrorAnswer(b, instr, `'${trap}' on proxy: the trap's result violates an invariant of the target`, s),
      (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
      r,
      CARRIER,
    ),
  ];
  return unlessUnheldOwnKey(b, instr, b.program, target, undefined, check, key)(b.fresh());
}

/** The Boolean ToBoolean(Get(descriptor, `field`)) into `result`. */
function flag(b: ObjectStaticBuilders, instr: IrInstr, descriptor: IrValueId, field: string, result: IrValueId) {
  const value = b.fresh();
  const read = getNamed(b, descriptor, field, value);
  return [...read.instrs, read.get, b.intrinsic(instr, "js.value.to_boolean", [value], result)];
}

/** `when` where the descriptor's `field` is false, else `false`, into the Boolean `result`. */
function unless(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  descriptor: IrValueId,
  field: string,
  when: Arm,
  result: IrValueId,
): IrInstr[] {
  const set = b.fresh();
  return [
    ...flag(b, instr, descriptor, field, set),
    b.branch(set, (s) => [booleanConst(false, s)], when, result, BOOLEAN),
  ];
}

/**
 * §10.5.8 step 10 and §10.5.9 step 10: a non-configurable own property of the target fixes what the trap may answer.
 * A read-only data property's value must be SameValue to `value`; an accessor whose `accessor` function is
 * `undefined` admits `accessorAdmits` alone (a [[Get]]'s `undefined`; no [[Set]]).
 */
const fixedProperty =
  (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, accessor: "get" | "set", accessorAdmits: Arm) =>
  (descriptor: IrValueId, result: IrValueId): IrInstr[] => {
    const [writable, isAccessor] = [b.fresh(), b.fresh()];
    const readOnly: Arm = (s) =>
      unless(
        b,
        instr,
        descriptor,
        "writable",
        (t) => {
          const [actual, same] = [b.fresh(), b.fresh()];
          const read = getNamed(b, descriptor, "value", actual);
          return [
            ...read.instrs,
            read.get,
            realmCall("js.object.same-value", [value, actual], same),
            { kind: "unary", op: "i32.eqz", rand: same, result: t, resultType: BOOLEAN },
          ];
        },
        s,
      );
    const withoutFunction: Arm = (s) => {
      const [fn, absent] = [b.fresh(), b.fresh()];
      const read = getNamed(b, descriptor, accessor, fn);
      return [
        ...read.instrs,
        read.get,
        ...b.kindTest(instr, "undefined", fn, absent),
        b.branch(
          absent,
          (t) => accessorAdmits(t),
          (t) => [booleanConst(false, t)],
          s,
          BOOLEAN,
        ),
      ];
    };
    const read = getNamed(b, descriptor, "writable", writable);
    return unless(
      b,
      instr,
      descriptor,
      "configurable",
      (s) => [
        ...read.instrs,
        read.get,
        ...b.kindTest(instr, "undefined", writable, isAccessor),
        b.branch(isAccessor, withoutFunction, readOnly, s, BOOLEAN),
      ],
      result,
    );
  };

/**
 * §10.5.7 step 9 and §10.5.10 step 11 (ES2020): an own property of the target may be reported absent only where it is
 * configurable and the target extensible.
 */
const reportedAbsent =
  (b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId) =>
  (descriptor: IrValueId, result: IrValueId): IrInstr[] => {
    const [extensible, locked] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.is-extensible", [target], extensible),
      { kind: "unary", op: "i32.eqz", rand: extensible, result: locked, resultType: BOOLEAN },
      b.branch(
        locked,
        (s) => [booleanConst(true, s)],
        (s) => unless(b, instr, descriptor, "configurable", (t) => [booleanConst(true, t)], s),
        result,
        BOOLEAN,
      ),
    ];
  };

/** The Boolean ToBoolean(`answer`) into `result`, after `check` where it is `checked` (true or false). */
function booleanTrapResult(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  answer: IrValueId,
  checked: boolean,
  check: () => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const truthy = b.fresh();
  const checkedArm: Arm = (s) => [...check(), booleanConst(checked, s)];
  const plain: Arm = (s) => [booleanConst(!checked, s)];
  return [
    b.intrinsic(instr, "js.value.to_boolean", [answer], truthy),
    b.branch(truthy, checked ? checkedArm : plain, checked ? plain : checkedArm, result, BOOLEAN),
  ];
}

/** §10.5.7 [[HasProperty]](key) of `proxy` into the Boolean `result`: the `in` operator's and Reflect.has's. */
function proxyHas(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  operand: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const key = b.fresh();
  const has = internalMethod(b, instr, proxy, {
    trap: "has",
    resultType: BOOLEAN,
    operands: [key],
    called: (target, answer, r) =>
      booleanTrapResult(
        b,
        instr,
        answer,
        false,
        () => checkTarget(b, instr, "has", target, key, reportedAbsent(b, instr, target)),
        r,
      ),
    forward: (target) => (r) => hasProperty(b, instr, target, key, r),
  });
  return [...toPropertyKey(b, instr, operand, key), ...has(result)];
}

/** `answer`, then `ok` where it is true, else the TypeError a strict write or delete throws for `trap`'s `false`. */
const unlessFalsish =
  (
    b: ObjectStaticBuilders,
    trap: ProxyTrap,
    throwTypeError: ThrowTypeError,
    answer: Arm,
    ok: Arm,
    resultType: IrType,
  ) =>
  (result: IrValueId): IrInstr[] => {
    const done = b.fresh();
    const falsish = (s: IrValueId) => throwTypeError(`'${trap}' on proxy: trap returned falsish`, s);
    return [...answer(done), b.branch(done, ok, falsish, result, resultType)];
  };

/** §10.5.8 [[Get]](key, receiver) of `proxy` into `result`, a carrier: the member read's and Reflect.get's. */
function proxyGet(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  key: IrValueId,
  receiver: IrValueId,
  result: IrValueId,
): IrInstr[] {
  return internalMethod(b, instr, proxy, {
    trap: "get",
    resultType: CARRIER,
    operands: [key, receiver],
    called: (target, answer, r) => [
      ...checkTarget(
        b,
        instr,
        "get",
        target,
        key,
        fixedProperty(b, instr, answer, "get", (s) => {
          const absent = b.fresh();
          return [
            ...b.kindTest(instr, "undefined", answer, absent),
            { kind: "unary", op: "i32.eqz", rand: absent, result: s, resultType: BOOLEAN },
          ];
        }),
      ),
      carried(answer, r),
    ],
    forward: (target) => (r) =>
      computedMemberAccess(b.memberAccess, { instr, recv: target, key, mode: { kind: "read", receiver } }, r),
  })(result);
}

/**
 * §10.5.9 [[Set]](key, value, proxy) of `proxy` into `result`: the Boolean (#8005) Reflect.set answers, or the unread
 * carrier of a PutValue, whose `false` strict code throws (`failure`).
 */
function proxySet(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  key: IrValueId,
  { value, failure }: WriteMode,
  throwTypeError: ThrowTypeError,
  result: IrValueId,
): IrInstr[] {
  const set = internalMethod(b, instr, proxy, {
    trap: "set",
    resultType: BOOLEAN,
    operands: [key, value, proxy],
    called: (target, answer, r) =>
      booleanTrapResult(
        b,
        instr,
        answer,
        true,
        () =>
          checkTarget(
            b,
            instr,
            "set",
            target,
            key,
            fixedProperty(b, instr, value, "set", (s) => [booleanConst(true, s)]),
          ),
        r,
      ),
    forward: () => (r) => b.abortAs(instr, "a Proxy's [[Set]] without a set trap", r, BOOLEAN),
  });
  const unread: Arm = (r) => [b.unreadAnswer(instr, r, CARRIER)];
  if (failure === "answer") return set(result);
  if (failure === "throw") return unlessFalsish(b, "set", throwTypeError, set, unread, CARRIER)(result);
  return [...set(b.fresh()), ...unread(result)];
}

/** §10.5.10 [[Delete]](key) of `proxy` into the Boolean `result`: `delete`'s and (#8005) Reflect.deleteProperty's. */
function proxyDelete(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  key: IrValueId,
  strict: boolean,
  throwTypeError: ThrowTypeError,
  result: IrValueId,
): IrInstr[] {
  const remove = internalMethod(b, instr, proxy, {
    trap: "deleteProperty",
    resultType: BOOLEAN,
    operands: [key],
    called: (target, answer, r) =>
      booleanTrapResult(
        b,
        instr,
        answer,
        true,
        () => checkTarget(b, instr, "deleteProperty", target, key, reportedAbsent(b, instr, target)),
        r,
      ),
    forward: (target) => (r) =>
      computedMemberAccess(b.memberAccess, { instr, recv: target, key, mode: { kind: "delete", strict: false } }, r),
  });
  const deleted: Arm = (r) => [booleanConst(true, r)];
  return strict ? unlessFalsish(b, "deleteProperty", throwTypeError, remove, deleted, BOOLEAN)(result) : remove(result);
}

/** The member access `site` on its proxy receiver into `result`: [[Get]], [[Set]] or [[Delete]] of ToPropertyKey(key). */
function proxyMemberAccess(
  b: ObjectStaticBuilders,
  site: MemberSite,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  const { instr, recv: proxy, mode } = site;
  const key = b.fresh();
  b.kinds.learn(
    key,
    b.admitted.filter((kind) => kind === "string" || kind === "symbol"),
  );
  const converted = toPropertyKey(b, instr, site.key, key);
  const access =
    mode.kind === "read"
      ? proxyGet(b, instr, proxy, key, mode.receiver ?? proxy, result)
      : mode.kind === "write"
        ? proxySet(b, instr, proxy, key, mode, throwTypeError, result)
        : proxyDelete(b, instr, proxy, key, mode.strict, throwTypeError, result);
  return [...converted, ...access];
}

/** (#8039) What a proxy answers (`MemberAccessBuilders.proxies`), where the program holds proxies. */
export const proxiesOf = (
  program: LegalizationProgram,
  statics: () => ObjectStaticBuilders,
): Pick<MemberAccessBuilders, "proxies"> =>
  holdsFamily(program, "proxy")
    ? {
        proxies: {
          access: (site, result, throwTypeError) => proxyMemberAccess(statics(), site, result, throwTypeError),
          has: (instr, proxy, operand, result) => proxyHas(statics(), instr, proxy, operand, result),
        },
      }
    : {};
