// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The steps §10.5's internal methods share to check a trap's answer against the proxy's target: the target as
 * no proxy, its own properties and their attributes, and the TypeError of a violated invariant.
 */
import type { ProxyTrap } from "../../shared/contracts/proxy.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { byProxy, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { flag, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst } from "./dynamic-value-types.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";

/** `then` with `value` as an object that is no proxy, else the run-time abort `reason`. */
export const unlessProxy = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  reason: string,
  then: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm => byProxy(b, instr, value, () => (s) => b.abortAs(instr, reason, s, resultType), then, resultType);

/**
 * `then` with a trap's `target` as no proxy, else the run-time abort: an invariant check reads the target's own
 * internal methods, at the step where the trap's answer first needs them.
 */
export const ordinaryTarget = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  then: (target: IrValueId) => Arm,
  resultType: IrType,
): Arm => unlessProxy(b, instr, target, "a Proxy whose target is a Proxy", then, resultType);

/** The TypeError `'trap' on proxy: …` where the Boolean `violated` is true, else nothing; its value is unread. */
export function invariant(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  trap: ProxyTrap,
  violated: IrValueId,
  result: IrValueId = b.fresh(),
): IrInstr {
  return b.branch(
    violated,
    (s) => typeErrorAnswer(b, instr, `'${trap}' on proxy: the trap's result violates an invariant of the target`, s),
    (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
    result,
    CARRIER,
  );
}

/** `then` with the target's own property `key`: its descriptor object, or `undefined`. */
export const ownDescriptor =
  (b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId, key: IrValueId, then: (descriptor: IrValueId) => Arm) =>
  (result: IrValueId): IrInstr[] => {
    const descriptor = b.fresh();
    const read: Arm = (r) => [realmCall("js.object.own-descriptor", [target, key], descriptor), ...then(descriptor)(r)];
    return unlessUnheldOwnKey(b, instr, b.program, target, { key, known: undefined }, read)(result);
  };

/** `when` where the descriptor's `field` is false, else `false`, into the Boolean `result`. */
export function unless(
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

/** Whether `value` may be a Proxy. */
export const mayBeProxy = (b: ObjectStaticBuilders, value: IrValueId): boolean =>
  b.kinds.kindsOf(value).includes("proxy");

/** What decides `value`'s capabilities: a proxy's innermost target ({@link proxyBase}), any other value itself. */
export const throughProxies = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId) =>
  mayBeProxy(b, value) ? proxyBase(b, instr, value) : { base: value, instrs: [] };

/** The [[ProxyTarget]] of `proxy`. */
export const targetOf =
  (proxy: IrValueId): Arm =>
  (r) => [realmCall("js.object.proxy-target", [proxy], r)];

/**
 * Peel proxy layers without observing handlers, each by `peel`. Both internal capabilities are inherited from the
 * ultimate target.
 */
export function proxyBase(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, peel = targetOf) {
  const slot = b.slot("proxy base", VALUE);
  const object = b.fresh(),
    target = b.fresh(),
    is = b.fresh(),
    base = b.fresh();
  b.kinds.learn(
    base,
    b.admitted.filter((kind) => kind !== "proxy"),
  );
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [readSlot(slot, object, CARRIER), ...b.kindTest(instr, "proxy", object, is, BOOLEAN)],
    condValue: is,
    body: [...peel(object)(target), writeSlot(slot, target)],
    result: null,
    resultType: null,
  };
  return { base, instrs: [writeSlot(slot, proxy), walk, readSlot(slot, base, CARRIER)] };
}
