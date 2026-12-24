// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) §10.5, §28.2: proxies on the Prepared path. `new Proxy(target, handler)` makes the realm's proxy carrier
 * (`proxy-realm-bodies.ts`); a value of the proxy kind reaches only the sites that answer it (`answeringProxies` of
 * the chains): the member access ([[Get]], [[Set]], [[Delete]]), `in` and Reflect's `get`, `set`, `has` and
 * `deleteProperty` ([[HasProperty]]), and (#8158) the `Object` statics and Reflect functions of [[GetPrototypeOf]],
 * [[IsExtensible]], [[PreventExtensions]], [[GetOwnProperty]], (#8211) [[SetPrototypeOf]] and (#8676) [[OwnPropertyKeys]]
 * (`dynamic-proxy-own-keys.ts`). (#8578) A site where only a proxy's identity counts (a collection's key), or that it
 * has no internal slot (a built-in method's receiver), runs no trap. The sites that run one
 * look up the trap on the handler (GetMethod), call it and check its answer against the target (the invariants of
 * §10.5.1-10.5.11), or, without a trap, run the internal method on the target, (#8158) through a chain of proxies that
 * forward. Calls and constructions share this walk (dynamic-proxy-invocation.ts). (#8541) [[Get]], [[HasProperty]],
 * [[Set]] and [[Delete]] are one function each in the program (dynamic-object-operations.ts), which the built-ins call
 * too, and (#9082) so are the methods an invariant check reads the target by, which may be a proxy itself, as may a
 * handler. A [[Set]] without a trap is OrdinarySet with the proxy as its Receiver (dynamic-ordinary-set.ts). (#8254) Every
 * operation on a revoked proxy throws before its trap's lookup ({@link unlessRevoked}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { PROXY_LENGTH, type ObjectTrap, type ProxyTrap } from "../../shared/contracts/proxy.js";
import { definePropertyOrThrow, describedBy, ordinaryDefine } from "./dynamic-define-property.js";
import { hasProperty, paddedArguments, toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { byProxy } from "./proxy-dispatch.js";
import {
  descriptorField,
  toPropertyDescriptor,
  descriptorFlag,
  ownDescriptor,
  unlessDescriptorFlag,
  whereSetFalse,
} from "./dynamic-descriptor-objects.js";
import { ordinarySet, setOnOther } from "./dynamic-ordinary-set.js";
import { ordinarySetPrototype, unsupportedChange } from "./dynamic-set-prototype.js";
import { VALUE, readSlot, slotValue, writeSlot } from "./dynamic-index-loop.js";
import { preventExtensionsOf } from "./dynamic-typed-array-resize.js";
import {
  computedMemberAccess,
  type MemberAccessBuilders,
  type ObjectTrapOperands,
  type MemberSite,
  type ThrowTypeError,
} from "./dynamic-member-access.js";
import {
  getNamedOf,
  objectOperation,
  SHARED_OBJECT_OPERATION,
  objectOperationType,
  sharedObjectOperation,
  type ObjectOperands,
  type ObjectOperation,
} from "./dynamic-object-operations.js";
import {
  callbackCall,
  realmCall,
  typeErrorAnswer,
  typeErrorThen,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { statementIf } from "./dynamic-value-types.js";
import {
  IS_OBJECT,
  holdsFamily,
  objectKinds,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { ownKeys } from "./dynamic-proxy-own-keys.js";
import { ownKeyList } from "./own-property-guards.js";
import { inheritsFrom, proxyInherits } from "./prototype-chain.js";
import { invariant } from "./proxy-target-checks.js";

/** The kinds of a trap that GetMethod reads as none. */
const NULLISH: readonly CarrierKind[] = ["undefined", "null"];

const NOT_OBJECT = "Cannot create proxy with a non-object as target or handler";

/** §28.2.1.1 Proxy(target, handler): a TypeError without `new`, then ProxyCreate (§10.5.14). */
export function dynamicProxyConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  if (instr.kind !== "dyn.construct") return typeErrorAnswer(b, instr, "Constructor Proxy requires 'new'", result);
  return proxyCreate(b, instr, args, result);
}

/** §10.5.14 ProxyCreate(target, handler) of the first two of `args`. */
export function proxyCreate(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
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
  const create: Arm = (r) => [realmCall("js.object.proxy-create", [target, handler], r)];
  b.kinds.learn(result, ["proxy"]);
  return [...padded.instrs, ...object(target, object(handler, create))(result)];
}

/** `extensible` or `locked` by IsExtensible(`target`), into the Boolean `result`. */
function byExtensibility(b: ObjectStaticBuilders, target: IrValueId, extensible: Arm, locked: Arm, result: IrValueId) {
  const is = b.fresh();
  return [objectOperation(b, "is-extensible", [target], is), b.branch(is, extensible, locked, result, BOOLEAN)];
}

/** A proxy's internal method: its trap `trap` called with its arguments, or `forward` on the target without one. */
export interface InternalMethod {
  readonly trap: ProxyTrap | "construct" | "apply";
  readonly resultType: IrType;
  /** The trap's answer checked against the target, into `result`. */
  readonly called: (target: IrValueId, answer: IrValueId, result: IrValueId) => IrInstr[];
  /** The trap's arguments after the target. */
  readonly operands: readonly IrValueId[];
  readonly prepare?: readonly IrInstr[];
  /** (#8166) The steps of the operation that precede the trap's lookup (Object.defineProperty's ToPropertyDescriptor). */
  readonly before?: readonly IrInstr[];
  /** The internal method of the target (no proxy). */
  readonly forward: (target: IrValueId) => Arm;
  /**
   * (#8596) Where the method looks at the prototype: its steps on an object whose prototype is a proxy
   * (`proxy-realm-bodies.ts`), by the object that holds its own properties and its prototype.
   */
  readonly linked?: (own: IrValueId, prototype: IrValueId) => Arm;
}

/** `linked` of the prototype of `proxy` where it is an object with a proxy as its prototype, else `unlinked`. */
function byLink(
  b: ObjectStaticBuilders,
  proxy: IrValueId,
  linked: (prototype: IrValueId) => Arm,
  unlinked: Arm,
  resultType: IrType,
): Arm {
  return (r) => {
    const [link, none] = [b.fresh(), b.fresh()];
    b.kinds.learn(link, ["proxy"]);
    return [
      realmCall("js.object.proxy-link", [proxy], link),
      { kind: "unary", op: "ref.is_null", rand: link, result: none, resultType: BOOLEAN },
      b.branch(none, unlinked, linked(link), r, resultType),
    ];
  };
}

/** `held` where `own` (an object without a prototype) holds `key`, else `inherited`. */
const ownOr =
  (b: ObjectStaticBuilders, own: IrValueId, key: IrValueId, held: Arm, inherited: Arm, resultType: IrType): Arm =>
  (r) => {
    const has = b.fresh();
    return [realmCall("js.object.has", [own, key], has), b.branch(has, held, inherited, r, resultType)];
  };

/** A {@link forwardingWalk}: its instructions, the object it reached and the slots of the trap it found and of its handler. */
interface ForwardingWalk {
  readonly instrs: IrInstr[];
  readonly reached: IrValueId;
  readonly found: number;
  /** (#8254) The handler whose trap was read: the trap's getter may have revoked the proxy since. */
  readonly savedHandler: number;
}

/**
 * (#8254) ValidateNonRevokedProxy(`proxy`) (§10.5.14.1): `then` with its [[ProxyHandler]], else the TypeError that names
 * the `operation`.
 */
export function unlessRevoked(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  operation: string,
  then: (handler: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const [handler, revoked] = [b.fresh(), b.fresh()];
  const message = `Cannot perform '${operation}' on a proxy that has been revoked`;
  const throwing: Arm = (r) => typeErrorThen({ ...b, carrier: CARRIER }, message, b.unreadAnswer(instr, r, resultType));
  return (r) => [
    realmCall("js.object.proxy-handler", [proxy], handler),
    ...b.kindTest(instr, "undefined", handler, revoked, BOOLEAN),
    b.branch(revoked, throwing, then(handler), r, resultType),
  ];
}

/**
 * §10.5.1-10.5.11 steps 1-7 over a chain of proxies: from `proxy`, a proxy whose handler's trap `name`
 * (GetMethod(handler, trap)) is `undefined` or `null` forwards to its target (steps 6-7: the target's own internal
 * method, which may be a proxy's). The walk ends at a proxy whose trap is defined, kept in the slot `found`, at a
 * target that is no proxy, or (`linked`) at an object whose prototype is a proxy: `reached`.
 */
function forwardingWalk(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { trap: name, linked }: InternalMethod,
  proxy: IrValueId,
): ForwardingWalk {
  const objects = objectKinds(b.admitted);
  const [current, found] = [b.slot(`${name} proxy`, VALUE), b.slot(`${name} trap`, VALUE)];
  const savedHandler = b.slot(`${name} handler`, VALUE);
  const forwards = (object: IrValueId, result: IrValueId): IrInstr[] => {
    const step =
      (handler: IrValueId): Arm =>
      (r) => {
        const trap = b.fresh();
        const read = getNamedOf(b, handler, name, trap);
        return [
          writeSlot(savedHandler, handler),
          ...read.instrs,
          read.get,
          writeSlot(found, trap),
          ...b.anyKind(instr, NULLISH, trap, r),
        ];
      };
    return unlessRevoked(b, instr, object, name, step, BOOLEAN)(result);
  };
  // The slot's value at the loop's condition, in its body and after it.
  const [visited, walked, reached] = [
    slotValue(b, current, objects),
    slotValue(b, current, objects),
    slotValue(b, current, objects),
  ];
  const [is, proceed, next] = [b.fresh(), b.fresh(), b.fresh()];
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [
      visited.read,
      ...b.kindTest(instr, "proxy", visited.value, is, BOOLEAN),
      b.branch(
        is,
        linked === undefined
          ? (s) => forwards(visited.value, s)
          : byLink(
              b,
              visited.value,
              () => (s) => [booleanConst(false, s)],
              (s) => forwards(visited.value, s),
              BOOLEAN,
            ),
        (s) => [booleanConst(false, s)],
        proceed,
        BOOLEAN,
      ),
    ],
    condValue: proceed,
    body: [walked.read, realmCall("js.object.proxy-target", [walked.value], next), writeSlot(current, next)],
    result: null,
    resultType: null,
  };
  return { instrs: [writeSlot(current, proxy), walk, reached.read], reached: reached.value, found, savedHandler };
}

/**
 * A proxy's internal method (§10.5.1-10.5.11) after its {@link forwardingWalk}: `forward` on a target that is no
 * proxy, else the TypeError for a trap that is not callable, or Call(trap, handler, «target, …operands») (step 8)
 * checked by `called`.
 */
export function internalMethod(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, method: InternalMethod): Arm {
  const { trap: name, resultType } = method;
  const objects = objectKinds(b.admitted);
  const chain = forwardingWalk(b, instr, method, proxy);
  const trapped =
    (reached: IrValueId): Arm =>
    (r) => {
      const [handler, target] = [b.fresh(), b.fresh()];
      b.kinds.learn(handler, objects);
      b.kinds.learn(target, objects);
      const trap = slotValue(
        b,
        chain.found,
        b.admitted.filter((kind) => !NULLISH.includes(kind)),
      );
      const callable = b.callable(instr, trap.value);
      const notCallable: Arm = (s) =>
        typeErrorThen(
          { ...b, carrier: CARRIER },
          `'${name}' on proxy: trap is not a function`,
          b.unreadAnswer(instr, s, resultType),
        );
      const call: Arm = (s) => {
        const answer = b.fresh();
        return [
          ...(method.prepare ?? []),
          ...callbackCall(
            b,
            instr,
            `the proxy's ${name} trap`,
            trap.value,
            handler,
            [target, ...method.operands],
            answer,
          ),
          ...method.called(target, answer, s),
        ];
      };
      return [
        readSlot(chain.savedHandler, handler, CARRIER),
        realmCall("js.object.proxy-target", [reached], target),
        trap.read,
        ...callable.instrs,
        b.branch(callable.cond, call, notCallable, r, resultType),
      ];
    };
  const { linked } = method;
  const atProxy = (reached: IrValueId): Arm => {
    if (linked === undefined) return trapped(reached);
    const onLinked =
      (prototype: IrValueId): Arm =>
      (r) => {
        const own = b.fresh();
        b.kinds.learn(own, ["object"]);
        return [realmCall("js.object.proxy-target", [reached], own), ...linked(own, prototype)(r)];
      };
    return byLink(b, reached, onLinked, trapped(reached), resultType);
  };
  return (r) => [
    ...(method.before ?? []),
    ...chain.instrs,
    ...byProxy(b, instr, chain.reached, atProxy, method.forward, resultType)(r),
  ];
}

/** Whether a trap's answer violates an invariant, by the target's own property (its descriptor object), into `result`. */
type Violation = (descriptor: IrValueId, result: IrValueId) => IrInstr[];

/**
 * The invariant check of a trap's answer: `violated` of the trap's `target` with its own property `key`
 * (its descriptor, a non-`undefined` value), the TypeError `'trap' on proxy: …` where it answers true, else nothing.
 */
function checkTarget(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  trap: ProxyTrap,
  target: IrValueId,
  key: IrValueId,
  violated: Violation,
): IrInstr[] {
  const check =
    (descriptor: IrValueId): Arm =>
    (r) => {
      const [absent, broken] = [b.fresh(), b.fresh()];
      return [
        ...b.kindTest(instr, "undefined", descriptor, absent),
        b.branch(
          absent,
          (s) => [booleanConst(false, s)],
          (s) => violated(descriptor, s),
          broken,
          BOOLEAN,
        ),
        invariant(b, instr, trap, broken, r),
      ];
    };
  return ownDescriptor(b, instr, target, key, check)(b.fresh());
}

/** `present` where the Boolean `absent` (the target's own property is) is false, else `absentAnswer`. */
const unlessAbsent =
  (b: ObjectStaticBuilders, absent: IrValueId, present: Arm, absentAnswer: boolean): Arm =>
  (result) => [b.branch(absent, (s) => [booleanConst(absentAnswer, s)], present, result, BOOLEAN)];

/**
 * §10.5.8 step 10 and §10.5.9 step 10: a non-configurable own property of the target fixes what the trap may answer.
 * A read-only data property's value must be SameValue to `value`; an accessor whose `accessor` function is
 * `undefined` admits `accessorAdmits` alone (a [[Get]]'s `undefined`; no [[Set]]).
 */
const fixedProperty =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    value: IrValueId,
    accessor: "get" | "set",
    accessorAdmits: Arm,
  ): Violation =>
  (descriptor, result) => {
    const [writable, isAccessor] = [b.fresh(), b.fresh()];
    const readOnly: Arm = (s) =>
      unlessDescriptorFlag(
        b,
        instr,
        descriptor,
        "writable",
        (t) => {
          const [actual, same] = [b.fresh(), b.fresh()];
          return [
            ...descriptorField(b, instr, descriptor, "value", actual),
            realmCall("js.object.same-value", [value, actual], same),
            { kind: "unary", op: "i32.eqz", rand: same, result: t, resultType: BOOLEAN },
          ];
        },
        s,
      );
    const withoutFunction: Arm = (s) => {
      const [fn, absent] = [b.fresh(), b.fresh()];
      return [
        ...descriptorField(b, instr, descriptor, accessor, fn),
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
    return unlessDescriptorFlag(
      b,
      instr,
      descriptor,
      "configurable",
      (s) => [
        ...descriptorField(b, instr, descriptor, "writable", writable),
        ...b.kindTest(instr, "undefined", writable, isAccessor),
        b.branch(isAccessor, withoutFunction, readOnly, s, BOOLEAN),
      ],
      result,
    );
  };

/**
 * §10.5.7 step 9 and §10.5.10 step 11 (ES2020): an own property of the target may be reported absent only where it is
 * configurable and the target, asked second, extensible.
 */
const reportedAbsent =
  (b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId): Violation =>
  (descriptor, result) => {
    const configurable = b.fresh();
    const [holds, violated]: Arm[] = [(s) => [booleanConst(false, s)], (s) => [booleanConst(true, s)]];
    return [
      ...descriptorFlag(b, instr, descriptor, "configurable", configurable),
      b.branch(configurable, (s) => byExtensibility(b, target, holds!, violated!, s), violated!, result, BOOLEAN),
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

/** §10.5.7 [[HasProperty]](key) of `proxy`, a Boolean. */
const proxyHas = (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, key: IrValueId): Arm =>
  internalMethod(b, instr, proxy, {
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
    linked: (own, prototype) =>
      ownOr(
        b,
        own,
        key,
        (r) => [booleanConst(true, r)],
        (r) => [objectOperation(b, "has", [prototype, key], r)],
        BOOLEAN,
      ),
  });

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

/**
 * §10.5.8 [[Get]](key, receiver) of `proxy`, a carrier. `forward`: the [[Get]] of a target that is no proxy, by default
 * the member read of a key known only at run time.
 */
export const proxyGet = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  key: IrValueId,
  receiver: IrValueId,
  forward: (target: IrValueId) => Arm = (target) => (r) =>
    computedMemberAccess(b.memberAccess, { instr, recv: target, key, mode: { kind: "read", receiver } }, r),
): Arm =>
  internalMethod(b, instr, proxy, {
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
    forward,
    linked: (own, prototype) =>
      ownOr(
        b,
        own,
        key,
        (r) => [realmCall("js.object.get", [own, key, receiver], r)],
        (r) => [objectOperation(b, "get", [prototype, key, receiver], r)],
        CARRIER,
      ),
  });

/** §10.5.9 [[Set]](key, value, receiver) of `proxy`, a Boolean. */
const proxySet = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  key: IrValueId,
  value: IrValueId,
  receiver: IrValueId,
): Arm =>
  internalMethod(b, instr, proxy, {
    trap: "set",
    resultType: BOOLEAN,
    operands: [key, value, receiver],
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
    forward: (target) => (r) =>
      computedMemberAccess(
        b.memberAccess,
        { instr, recv: target, key, mode: { kind: "write", value, failure: "answer", receiver } },
        r,
      ),
    linked: (own, prototype) => setOnOther(b, instr, [own, key, value, receiver], (r) => [carried(prototype, r)]),
  });

/** §10.5.10 [[Delete]](key) of `proxy`, a Boolean. */
const proxyDelete = (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, key: IrValueId): Arm =>
  internalMethod(b, instr, proxy, {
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

/** The access `mode` of a site on its proxy receiver under the property key `key`. */
function proxyAccess(
  b: ObjectStaticBuilders,
  { instr, recv: proxy, mode }: MemberSite,
  key: IrValueId,
  throwTypeError: ThrowTypeError,
): Arm {
  if (mode.kind === "read") return (r) => [objectOperation(b, "get", [proxy, key, mode.receiver ?? proxy], r)];
  if (mode.kind === "delete") {
    const remove: Arm = (r) => [objectOperation(b, "delete", [proxy, key], r)];
    const deleted: Arm = (r) => [booleanConst(true, r)];
    return mode.strict ? unlessFalsish(b, "deleteProperty", throwTypeError, remove, deleted, BOOLEAN) : remove;
  }
  const set: Arm = (r) => [objectOperation(b, "set", [proxy, key, mode.value, mode.receiver ?? proxy], r)];
  // PutValue's answer is unread; its `false` is strict code's TypeError.
  const unread: Arm = (r) => [b.unreadAnswer(instr, r, CARRIER)];
  if (mode.failure === "answer") return set;
  if (mode.failure === "throw") return unlessFalsish(b, "set", throwTypeError, set, unread, CARRIER);
  return (r) => [...set(b.fresh()), ...unread(r)];
}

/** The member access `site` on its proxy receiver into `result`: [[Get]], [[Set]] or [[Delete]] of ToPropertyKey(key). */
function proxyMemberAccess(
  b: ObjectStaticBuilders,
  site: MemberSite,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  const key = b.fresh();
  b.kinds.learn(
    key,
    b.admitted.filter((kind) => kind === "string" || kind === "symbol"),
  );
  const converted = toPropertyKey(b, site.instr, site.key, key);
  return [...converted, ...proxyAccess(b, site, key, throwTypeError)(result)];
}

/** (#8158) The internal methods of the `Object` statics' traps, each over its operands after the proxy. */
type ObjectTrapMethods = {
  readonly [T in ObjectTrap]: (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    operands: ObjectTrapOperands[T],
  ) => InternalMethod;
};

/** The invariant §10.5.1 and §10.5.2 share: on a target that is not extensible, `answer` is its own prototype. */
function checkLockedPrototype(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  answer: IrValueId,
  trap: "getPrototypeOf" | "setPrototypeOf",
): IrInstr[] {
  const differs = b.fresh();
  const compared: Arm = (s) => {
    const [prototype, same] = [b.fresh(), b.fresh()];
    return [
      objectOperation(b, "get-prototype-of", [target], prototype),
      realmCall("js.object.same-value", [answer, prototype], same),
      { kind: "unary", op: "i32.eqz", rand: same, result: s, resultType: BOOLEAN },
    ];
  };
  return [
    ...byExtensibility(b, target, (s) => [booleanConst(false, s)], compared, differs),
    invariant(b, instr, trap, differs),
  ];
}

/**
 * §10.5.1 [[GetPrototypeOf]]: the trap's answer, an object or `null`, must be the target's own prototype where the
 * target is not extensible.
 */
const getPrototypeOf: ObjectTrapMethods["getPrototypeOf"] = (b, instr) => ({
  trap: "getPrototypeOf",
  resultType: CARRIER,
  operands: [],
  called: (target, answer, result) =>
    b.answeringProxies.splitKinds(
      instr,
      answer,
      (kind) => IS_OBJECT[kind] || kind === "null",
      (r) => [...checkLockedPrototype(b, instr, target, answer, "getPrototypeOf"), carried(answer, r)],
      () => (r) => typeErrorAnswer(b, instr, "'getPrototypeOf' on proxy: trap returned neither object nor null", r),
      result,
      CARRIER,
    ),
  forward: (target) => (r) => [realmCall("js.object.get-prototype-of", [target], r)],
  linked: (_own, prototype) => (r) => [carried(prototype, r)],
});

/** §10.5.3 [[IsExtensible]]: ToBoolean of the trap's answer, which must be the target's own. */
const isExtensible: ObjectTrapMethods["isExtensible"] = (b, instr) => ({
  trap: "isExtensible",
  resultType: BOOLEAN,
  operands: [],
  called: (target, answer, result) => {
    const [extensible, differs] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.to_boolean", [answer], result),
      objectOperation(b, "is-extensible", [target], extensible),
      { kind: "binary", op: "i32.ne", lhs: result, rhs: extensible, result: differs, resultType: BOOLEAN },
      invariant(b, instr, "isExtensible", differs),
    ];
  },
  forward: (target) => (r) => [realmCall("js.object.is-extensible", [target], r)],
});

/** §10.5.4 [[PreventExtensions]]: ToBoolean of the trap's answer, which may be true only for a locked target. */
const preventExtensions: ObjectTrapMethods["preventExtensions"] = (b, instr) => ({
  trap: "preventExtensions",
  resultType: BOOLEAN,
  operands: [],
  called: (target, answer, result) =>
    booleanTrapResult(
      b,
      instr,
      answer,
      true,
      () => {
        const extensible = b.fresh();
        return [
          objectOperation(b, "is-extensible", [target], extensible),
          invariant(b, instr, "preventExtensions", extensible),
        ];
      },
      result,
    ),
  forward: (target) => preventExtensionsOf(b, target),
});

/**
 * IsCompatiblePropertyDescriptor(`extensible`, `descriptor`, `current`) (§10.1.6.2), as the realm's
 * ValidateAndApplyPropertyDescriptor answers it: the define of `descriptor` on a new object that holds `current` (a
 * descriptor object, or `undefined` where `absent`) as its own property and is as extensible as the target was,
 * which throws the TypeError where the descriptor is not compatible.
 */
function compatible(
  b: ObjectStaticBuilders,
  key: IrValueId,
  current: IrValueId,
  absent: IrValueId,
  extensible: IrValueId,
  descriptor: IrValueId,
): IrInstr[] {
  const probe = b.fresh();
  return [
    realmCall("js.object.create-null", [], probe),
    statementIf(absent, [], [realmCall("js.object.descriptor-define", [probe, key, current])]),
    statementIf(extensible, [], [realmCall("js.object.prevent-extensions", [probe], b.fresh())]),
    realmCall("js.object.descriptor-define", [probe, key, descriptor]),
  ];
}

/**
 * §10.5.5 steps 10-17 for a trap's descriptor object `answer`: the target's own property `current` and IsExtensible of
 * the target, read before ToPropertyDescriptor and CompletePropertyDescriptor run the answer's getters (the realm's
 * define on a new object, read back as FromPropertyDescriptor); the completed descriptor compatible with `current`; a
 * non-configurable answer needs a non-configurable own property, which (ES2020) is not writable where the answer is
 * not.
 */
function reportedDescriptor(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  key: IrValueId,
  answer: IrValueId,
): Arm {
  const check =
    (current: IrValueId): Arm =>
    (r) => {
      const [extensible, scratch, completed] = [b.fresh(), b.fresh(), b.fresh()];
      const [absent, unconfigurable, unwritable] = [b.fresh(), b.fresh(), b.fresh()];
      const writableField: Arm = (s) =>
        whereSetFalse(b, instr, completed, "writable", (t) => descriptorFlag(b, instr, current, "writable", t), s);
      return [
        objectOperation(b, "is-extensible", [target], extensible),
        realmCall("js.object.create-null", [], scratch),
        realmCall("js.object.descriptor-define", [scratch, key, answer]),
        realmCall("js.object.own-descriptor", [scratch, key], completed),
        ...b.kindTest(instr, "undefined", current, absent),
        ...compatible(b, key, current, absent, extensible, completed),
        ...unlessDescriptorFlag(
          b,
          instr,
          completed,
          "configurable",
          unlessAbsent(b, absent, (s) => descriptorFlag(b, instr, current, "configurable", s), true),
          unconfigurable,
        ),
        invariant(b, instr, "getOwnPropertyDescriptor", unconfigurable),
        ...unlessDescriptorFlag(
          b,
          instr,
          completed,
          "configurable",
          unlessAbsent(b, absent, writableField, false),
          unwritable,
        ),
        invariant(b, instr, "getOwnPropertyDescriptor", unwritable),
        carried(completed, r),
      ];
    };
  return ownDescriptor(b, instr, target, key, check);
}

/**
 * §10.5.5 [[GetOwnProperty]](key): the trap's answer, `undefined` (where the target's own property may be reported
 * absent) or a descriptor object ({@link reportedDescriptor}); a proxy as the answer is the chains' abort.
 */
const getOwnPropertyDescriptor: ObjectTrapMethods["getOwnPropertyDescriptor"] = (b, instr, [key]) => ({
  trap: "getOwnPropertyDescriptor",
  resultType: CARRIER,
  operands: [key],
  called: (target, answer, result) =>
    b.splitKinds(
      instr,
      answer,
      (kind) => kind === "undefined",
      (r) => [
        ...checkTarget(b, instr, "getOwnPropertyDescriptor", target, key, reportedAbsent(b, instr, target)),
        b.intrinsic(instr, "js.value.undefined", [], r),
      ],
      (others) => (r) =>
        b.splitKinds(
          instr,
          answer,
          (kind) => IS_OBJECT[kind],
          reportedDescriptor(b, instr, target, key, answer),
          () => (s) =>
            typeErrorAnswer(
              b,
              instr,
              "'getOwnPropertyDescriptor' on proxy: trap returned neither object nor undefined",
              s,
            ),
          r,
          CARRIER,
          others,
        ),
      result,
      CARRIER,
    ),
  forward: (target) => ownDescriptor(b, instr, target, key, (descriptor) => (r) => [carried(descriptor, r)]),
});

/**
 * §10.5.6 steps 10-16 for a trap's `true` answer, against the target's own property `current` and IsExtensible of the
 * target, read after the trap: `record` (Desc) compatible with `current`; a non-configurable Desc needs a
 * non-configurable own property, (ES2020) a non-writable one a property that is not a writable, non-configurable
 * data property.
 */
function definedOnTarget(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  key: IrValueId,
  record: IrValueId,
): IrInstr[] {
  const check =
    (current: IrValueId): Arm =>
    (r) => {
      const [extensible, absent, unconfigurable, unwritable] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
      const writableData: Arm = (s) =>
        unlessDescriptorFlag(
          b,
          instr,
          current,
          "configurable",
          (t) => descriptorFlag(b, instr, current, "writable", t),
          s,
        );
      return [
        objectOperation(b, "is-extensible", [target], extensible),
        ...b.kindTest(instr, "undefined", current, absent),
        ...compatible(b, key, current, absent, extensible, record),
        ...whereSetFalse(
          b,
          instr,
          record,
          "configurable",
          unlessAbsent(b, absent, (s) => descriptorFlag(b, instr, current, "configurable", s), true),
          unconfigurable,
        ),
        invariant(b, instr, "defineProperty", unconfigurable),
        ...whereSetFalse(b, instr, record, "writable", unlessAbsent(b, absent, writableData, false), unwritable),
        invariant(b, instr, "defineProperty", unwritable, r),
      ];
    };
  return ownDescriptor(b, instr, target, key, check)(b.fresh());
}

/**
 * §10.5.6 [[DefineOwnProperty]](key, Desc): Desc is ToPropertyDescriptor(attributes), run before the trap's lookup and
 * kept as a new object holding its fields alone (`record`); the trap gets FromPropertyDescriptor(Desc), another such
 * object, and its `true` answer is checked against the target ({@link definedOnTarget}). Without a trap, the target's
 * own [[DefineOwnProperty]], whose `false` is `failure`.
 */
const defineProperty: ObjectTrapMethods["defineProperty"] = (b, instr, [key, attributes, failure]) => {
  const [record, descriptor] = [b.fresh(), b.fresh()];
  b.kinds.learn(record, ["object"]);
  const converted: Arm = (r) => toPropertyDescriptor(b, attributes, r);
  const unread: Arm = (r) => [b.unreadAnswer(instr, r, CARRIER)];
  const forward =
    (target: IrValueId): Arm =>
    (r) => {
      const defined = b.fresh();
      return failure === "throw"
        ? [...definePropertyOrThrow(b, instr, target, key, record, unread)(defined), booleanConst(true, r)]
        : [
            ...ordinaryDefine(b, instr, target, key, record)(defined),
            b.intrinsic(instr, "js.value.to_boolean", [defined], r),
          ];
    };
  return {
    trap: "defineProperty",
    resultType: BOOLEAN,
    before: [
      ...describedBy(b, instr, attributes, converted)(record),
      realmCall("js.object.create-default", [], descriptor),
      realmCall("js.object.descriptor-fields", [descriptor, record]),
    ],
    operands: [key, descriptor],
    called: (target, answer, result) =>
      booleanTrapResult(b, instr, answer, true, () => definedOnTarget(b, instr, target, key, record), result),
    forward,
  };
};

/** §10.5.2. A falsy result needs no target access. A truthy result on a locked target
 * must agree with the actual prototype after all effects of the handler. */
const setPrototypeOf: ObjectTrapMethods["setPrototypeOf"] = (b, instr, [proto]) => ({
  trap: "setPrototypeOf",
  resultType: BOOLEAN,
  operands: [proto],
  called: (target, answer, result) =>
    booleanTrapResult(
      b,
      instr,
      answer,
      true,
      () => checkLockedPrototype(b, instr, target, proto, "setPrototypeOf"),
      result,
    ),
  forward: (target) => ordinarySetPrototype(b, instr, target, proto),
  // The link is immutable: a change is the abort, also one refused as a cycle.
  linked: (own, prototype) => (r) => {
    const same = b.fresh();
    const change: Arm = (s) => byExtensibility(b, own, unsupportedChange(b, instr), (t) => [booleanConst(false, t)], s);
    return [
      realmCall("js.object.same-value", [prototype, proto], same),
      b.branch(same, (s) => [booleanConst(true, s)], change, r, BOOLEAN),
    ];
  },
});

const OBJECT_TRAP_METHODS: ObjectTrapMethods = {
  getPrototypeOf,
  setPrototypeOf,
  isExtensible,
  preventExtensions,
  getOwnPropertyDescriptor,
  defineProperty,
  ownKeys,
};

/** The internal method of each operation, for its operands (the object first). */
type InternalMethods = {
  readonly [O in ObjectOperation]: (b: ObjectStaticBuilders, instr: IrInstr, ...operands: ObjectOperands<O>) => Arm;
};

/** The operation that runs an `Object` trap's internal method, where the operations have it. */
const TRAP_OPERATIONS = {
  getPrototypeOf: "get-prototype-of",
  isExtensible: "is-extensible",
  getOwnPropertyDescriptor: "own-descriptor",
  ownKeys: "own-keys",
} as const satisfies Partial<Record<ObjectTrap, ObjectOperation>>;
type OperationTrap = keyof typeof TRAP_OPERATIONS;
const isOperationTrap = (trap: ObjectTrap): trap is OperationTrap => trap in TRAP_OPERATIONS;

const objectTrap =
  <T extends OperationTrap>(trap: T) =>
  (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, ...operands: ObjectTrapOperands[T]): Arm =>
    internalMethod(b, instr, proxy, OBJECT_TRAP_METHODS[trap](b, instr, operands));

const PROXY_OPERATIONS: InternalMethods = {
  get: proxyGet,
  has: proxyHas,
  set: proxySet,
  delete: proxyDelete,
  "get-prototype-of": objectTrap("getPrototypeOf"),
  "is-extensible": objectTrap("isExtensible"),
  "own-descriptor": objectTrap("getOwnPropertyDescriptor"),
  "own-keys": objectTrap("ownKeys"),
  inherits: proxyInherits,
};

const realmBody =
  <O extends ObjectOperation>(operation: O) =>
  (_b: ObjectStaticBuilders, _instr: IrInstr, ...operands: ObjectOperands<O>): Arm =>
  (r) => [realmCall(`js.object.${operation}`, operands, r)];

/** An operation of an object that is no proxy: the realm's body, which answers a [[Set]] on its own Receiver alone. */
const ORDINARY_OPERATIONS: InternalMethods = {
  get: realmBody("get"),
  has: realmBody("has"),
  set: ordinarySet,
  delete: realmBody("delete"),
  "get-prototype-of": realmBody("get-prototype-of"),
  "is-extensible": realmBody("is-extensible"),
  "own-descriptor": (b, instr, object, key) =>
    ownDescriptor(b, instr, object, key, (descriptor) => (r) => [carried(descriptor, r)]),
  "own-keys": (b, instr, object) => ownKeyList(b, instr, b.program, object, "js.object.own-keys"),
  inherits: inheritsFrom,
};

/**
 * (#8541) The bodies of the shared object operations (`dynamic-object-operations.ts`), by helper symbol: a proxy's
 * internal method, else the realm's.
 */
export const OBJECT_OPERATION_ALGORITHMS = SHARED_OBJECT_OPERATION.members.map(
  <O extends ObjectOperation>(operation: O) =>
    [
      SHARED_OBJECT_OPERATION.helperOf(operation),
      (b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] => {
        const [object, ...others] = instr.args as readonly IrValueId[];
        const run =
          (methods: InternalMethods) =>
          (receiver: IrValueId): Arm =>
            methods[operation](b, instr, ...([receiver, ...others] as readonly IrValueId[] as ObjectOperands<O>));
        return byProxy(
          b,
          instr,
          object!,
          run(PROXY_OPERATIONS),
          run(ORDINARY_OPERATIONS),
          objectOperationType(operation),
        )(instr.result!);
      },
    ] as const,
);

/**
 * (#8039) What a proxy answers (`MemberAccessBuilders.proxies`), where the program holds proxies. `tag`: `proxyTag`,
 * whose module reads by this one.
 */
export const proxiesOf = (
  program: LegalizationProgram,
  statics: () => ObjectStaticBuilders,
  tag: (b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, result: IrValueId) => IrInstr[],
): Pick<MemberAccessBuilders, "proxies"> =>
  holdsFamily(program, "proxy")
    ? {
        proxies: {
          access: (site, result, throwTypeError) => proxyMemberAccess(statics(), site, result, throwTypeError),
          tag: (instr, proxy, result) => tag(statics(), instr, proxy, result),
          has: (instr, proxy, operand, result) => {
            const b = statics();
            const key = b.fresh();
            return [...toPropertyKey(b, instr, operand, key), objectOperation(b, "has", [proxy, key], result)];
          },
          internal: (instr, trap, proxy, operands, result) => {
            const b = statics();
            // The operands are the trap's (`ObjectTrapOperands`), which TypeScript cannot relate to a union of traps.
            if (isOperationTrap(trap))
              return [sharedObjectOperation(TRAP_OPERATIONS[trap], [proxy, ...operands] as never, result)];
            return internalMethod(b, instr, proxy, OBJECT_TRAP_METHODS[trap](b, instr, operands))(result);
          },
        },
      }
    : {};
