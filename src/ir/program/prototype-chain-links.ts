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
import type { MemberAccessBuilders, MemberSite, ProxyArms, ThrowTypeError } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN } from "./dynamic-value-types.js";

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
  b: ObjectStaticBuilders,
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

/** A primitive's read or write of `key` on `base`, the object it inherits from. */
interface PrimitiveAccess extends Pick<MemberSite, "instr" | "recv" | "key"> {
  readonly mode: Exclude<MemberSite["mode"], { kind: "delete" }>;
  readonly base: IrValueId;
}

/**
 * (#9723) The access of a primitive where a program may give `base` a prototype that is a proxy: the proxy's [[Get]] or
 * [[Set]] with the primitive as receiver where `base` has no own `key`, else `ordinary`, which the realm answers.
 */
export function throughProxyAbove(
  b: MemberAccessBuilders,
  { instr, recv, key, mode, base }: PrimitiveAccess,
  ordinary: Arm,
  throwTypeError: ThrowTypeError,
): Arm {
  const { proxies } = b;
  if (proxies === undefined || !b.objects.setsPrototypeOf) return ordinary;
  return (r) => {
    const [parent, proxy, isProxy, passes] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    b.kinds.learn(proxy, ["proxy"]);
    const lacksKey: Arm = (s) => {
      const own = b.fresh();
      return [
        ...b.selectorCall("js.object.has-own", [base, key], 0, own),
        { kind: "unary", op: "i32.eqz", rand: own, result: s, resultType: BOOLEAN },
      ];
    };
    const proxied: Arm = (s) => [
      carried(parent, proxy),
      ...proxies.access({ instr, recv: proxy, key, mode: { ...mode, receiver: recv } }, s, throwTypeError),
    ];
    return [
      realmCall("js.object.get-prototype-of", [base], parent),
      ...b.anyKind(instr, ["proxy"], parent, isProxy),
      b.branch(isProxy, lacksKey, (s) => [booleanConst(false, s)], passes, BOOLEAN),
      b.branch(passes, proxied, ordinary, r, b.carrier),
    ];
  };
}

/** [[Get]] of `key` on `base`, the object the primitive `recv` inherits from ({@link throughProxyAbove}). */
export const getFromPrimitiveBase = (
  b: MemberAccessBuilders,
  access: Omit<PrimitiveAccess, "mode">,
  ordinary: Arm = (r) => [realmCall("js.object.get", [access.base, access.key, access.recv], r)],
): Arm =>
  throughProxyAbove(b, { ...access, mode: { kind: "read" } }, ordinary, () => {
    throw new Error("a [[Get]] refuses nothing");
  });
