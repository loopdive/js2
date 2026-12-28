// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8158) The dispatch of a site between a proxy, answered by its internal methods, and a value of another kind. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst, carried } from "./dynamic-value-types.js";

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

/**
 * (#9748) {@link withProxies} for the [[SetPrototypeOf]] of `value`. An object with a proxy among its prototypes is a value
 * of the proxy kind, but where it is a record it holds its link itself, which `ordinary` changes.
 */
export function byLinkHolder(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  proxied: (proxies: ProxyArms, proxy: IrValueId) => Arm,
  ordinary: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const { proxies } = b.memberAccess;
  const kinds = b.kinds.kindsOf(value);
  if (proxies === undefined || !kinds.includes("proxy") || !kinds.includes("object"))
    return withProxies(b, instr, value, proxied, ordinary, resultType);
  const [isRecord, isProxy, proxy, object] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(proxy, ["proxy"]);
  b.kinds.learn(
    object,
    kinds.filter((kind) => kind !== "proxy"),
  );
  return (r) => [
    realmCall("js.object.is-ordinary-carrier", [value], isRecord),
    b.branch(
      isRecord,
      (s) => [booleanConst(false, s)],
      (s) => b.anyKind(instr, ["proxy"], value, s),
      isProxy,
      BOOLEAN,
    ),
    b.branch(
      isProxy,
      (s) => [carried(value, proxy), ...proxied(proxies, proxy)(s)],
      (s) => [carried(value, object), ...ordinary(object)(s)],
      r,
      resultType,
    ),
  ];
}
