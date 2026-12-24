// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8158) The dispatch of a site between a proxy, answered by its internal methods, and a value of another kind. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { carried, type Arm } from "./dynamic-value-chains.js";

/**
 * (#8158) `proxied` where the program holds proxies (`MemberAccessBuilders.proxies`) and the once-evaluated `value` is
 * one, else `ordinary` with it as a value of its other kinds.
 */
export function withProxies(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  proxied: (proxies: ProxyArms, proxy: IrValueId) => Arm,
  ordinary: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const { proxies } = b.memberAccess;
  if (proxies === undefined) return ordinary(value);
  return byProxy(b, instr, value, (proxy) => proxied(proxies, proxy), ordinary, resultType);
}

/**
 * (#8158) `proxied` with the once-evaluated `value` as a proxy, else `other` with it as a value of its other kinds:
 * the dispatch of a site that answers a proxy by its internal method.
 */
export function byProxy(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  proxied: (proxy: IrValueId) => Arm,
  other: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const [proxy, object] = [b.fresh(), b.fresh()];
  b.kinds.learn(proxy, ["proxy"]);
  b.kinds.learn(
    object,
    b.kinds.kindsOf(value).filter((kind) => kind !== "proxy"),
  );
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      value,
      (kind) => kind === "proxy",
      (s) => [carried(value, proxy), ...proxied(proxy)(s)],
      () => (s) => [carried(value, object), ...other(object)(s)],
      r,
      resultType,
    );
}
