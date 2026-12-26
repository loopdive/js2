// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Objects with a link that is no ordinary object: an object whose prototype is a proxy (#8596) or a
 * function (#9007). The realm's ordinary object links another one only, so such an object is a value of the proxy kind,
 * whose carrier holds its own properties and the link (`proxy-realm-bodies.ts`). (#9401) An object that exists becomes
 * one where its prototype, or one further up, becomes a proxy: it stays its own holder of its properties.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { Arm } from "./dynamic-value-chains.js";
import { linksFunctionsToProxies, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanConst } from "./dynamic-value-types.js";

/** Whether an object may link a prototype of `kind` by the proxy carrier, which the program must hold. */
export const linksByProxy = (kind: CarrierKind, proxies: ProxyArms | undefined): boolean =>
  proxies !== undefined && (kind === "proxy" || kind === "function");

/** The object with the properties of `own`, an object without a prototype, and the link `prototype`. */
export const linkedObject =
  (b: Pick<FunctionOperationBuilders, "fresh">, own: IrValueId, prototype: IrValueId): Arm =>
  (r) => {
    const handler = b.fresh();
    return [
      realmCall("js.object.create-null", [], handler),
      realmCall("js.object.create-linked", [own, handler, prototype], r),
    ];
  };

/** `linked` of the prototype of `proxy` where it is an object with a link, else `unlinked`. */
export function byLink(
  b: Pick<FunctionOperationBuilders, "fresh" | "kinds" | "branch">,
  proxy: IrValueId,
  linked: (prototype: IrValueId) => Arm,
  unlinked: Arm,
  resultType: IrType,
): Arm {
  return (r) => {
    const [link, none] = [b.fresh(), b.fresh()];
    b.kinds.learn(link, ["proxy", "function"]);
    return [
      realmCall("js.object.proxy-link", [proxy], link),
      { kind: "unary", op: "ref.is_null", rand: link, result: none, resultType: BOOLEAN },
      b.branch(none, unlinked, linked(link), r, resultType),
    ];
  };
}

/**
 * Whether `value`, an object or null, is a proxy, whose target is another object. An object that inherits from one is of
 * the proxy kind too, but its own holder.
 */
export function isProxyItself(
  b: Pick<FunctionOperationBuilders, "fresh" | "kinds" | "branch">,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const is = b.fresh();
  const known =
    (answer: boolean): Arm =>
    (r) => [booleanConst(answer, r)];
  const unlinked = byLink(b, value, () => known(false), known(true), BOOLEAN);
  return [realmCall("js.object.is-proxy", [value], is), b.branch(is, unlinked, known(false), result, BOOLEAN)];
}

/** {@link isProxyItself} of the function value or proxy `value`: (#9756) without a link where no function may have one. */
export const wrapsFunction = (
  b: Parameters<typeof isProxyItself>[0] & Pick<FunctionOperationBuilders, "program">,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] =>
  linksFunctionsToProxies(b.program)
    ? isProxyItself(b, value, result)
    : [realmCall("js.object.is-proxy", [value], result)];
