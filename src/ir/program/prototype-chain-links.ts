// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Objects with a link that is no ordinary object: an object whose prototype is a proxy (#8596) or a
 * function (#9007). The realm's ordinary object links another one only, so such an object is a value of the proxy kind,
 * whose carrier holds its own properties and the link (`proxy-realm-bodies.ts`).
 */
import type { IrValueId } from "../core/nodes.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";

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
