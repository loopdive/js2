// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The TypeError of a trap's answer that violates an invariant of the proxy's target, and what a value that may
 * be a proxy is below its proxies.
 */
import type { ProxyTrap } from "../../shared/contracts/proxy.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { byProxy } from "./proxy-dispatch.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { byLink } from "./prototype-chain-links.js";
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";

/** `then` with `value` as an object that is no proxy, else the run-time abort `reason`. */
export const unlessProxy = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  reason: string,
  then: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm => byProxy(b, instr, value, () => (s) => b.abortAs(instr, reason, s, resultType), then, resultType);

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
 * ultimate target. An object with a link (`prototype-chain-links.ts`) is the last one: the holder of its own properties.
 */
export function proxyBase(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, peel = targetOf) {
  const slot = b.slot("proxy base", VALUE);
  const [object, target, is, peels, last, base] = Array.from({ length: 6 }, b.fresh) as IrValueId[];
  b.kinds.learn(
    base,
    b.admitted.filter((kind) => kind !== "proxy"),
  );
  const stop: Arm = (r) => [booleanConst(false, r)];
  const unlinked: Arm = (r) => [booleanConst(true, r)];
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [
      readSlot(slot, object, CARRIER),
      ...b.kindTest(instr, "proxy", object, is, BOOLEAN),
      b.branch(
        is,
        byLink(b, object, () => stop, unlinked, BOOLEAN),
        stop,
        peels,
        BOOLEAN,
      ),
    ],
    condValue: peels,
    body: [...peel(object)(target), writeSlot(slot, target)],
    result: null,
    resultType: null,
  };
  const holder = byProxy(b, instr, last, targetOf, (other) => (r) => [carried(other, r)], CARRIER)(base);
  return { base, instrs: [writeSlot(slot, proxy), walk, readSlot(slot, last, CARRIER), ...holder] };
}
