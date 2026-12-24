// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Prototype chains with a link that is no ordinary object: a proxy, or an object whose prototype is a proxy (#8596) or a
 * function (#9007). The realm's ordinary object links another one only, so such an object is a value of the proxy kind,
 * whose carrier holds its own properties and the link (`proxy-realm-bodies.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import { POSITION, VALUE, readSlot, slotValue, writeSlot } from "./dynamic-index-loop.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanConst, statementIf } from "./dynamic-value-types.js";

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

/**
 * Whether `prototype` is on the chain of the proxy `value`: each proxy's [[GetPrototypeOf]] in turn, and from the first
 * object that is no proxy `rest`.
 */
export function proxyInherits(
  b: FunctionOperationBuilders,
  instr: IrInstr,
  proxies: ProxyArms,
  value: IrValueId,
  prototype: IrValueId,
  rest: (object: IrValueId) => Arm,
): Arm {
  const [current, found] = [b.slot("chain link", VALUE), b.slot("chain found", POSITION)];
  const visited = slotValue(b, current, [...b.objects, "null"]);
  const walked = slotValue(b, current, ["proxy"]);
  const reached = slotValue(b, current, [...b.objects.filter((kind) => kind !== "proxy"), "null"]);
  const [before, isProxy, searching, proceed] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const [next, same, no, yes, answer] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const walk: IrInstr = {
    kind: "while.loop",
    cond: [
      visited.read,
      ...b.kindTest(instr, "proxy", visited.value, isProxy, BOOLEAN),
      readSlot(found, before, BOOLEAN),
      { kind: "unary", op: "i32.eqz", rand: before, result: searching, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: isProxy, rhs: searching, result: proceed, resultType: BOOLEAN },
    ],
    condValue: proceed,
    body: [
      walked.read,
      ...proxies.internal(instr, "getPrototypeOf", walked.value, [], next),
      b.intrinsic(instr, "js.value.strict_eq", [next, prototype], same),
      statementIf(same, [booleanConst(true, yes), writeSlot(found, yes)], [writeSlot(current, next)]),
    ],
    result: null,
    resultType: null,
  };
  return (r) => [
    writeSlot(current, value),
    booleanConst(false, no),
    writeSlot(found, no),
    walk,
    readSlot(found, answer, BOOLEAN),
    b.branch(
      answer,
      (s) => [booleanConst(true, s)],
      (s) => [reached.read, ...rest(reached.value)(s)],
      r,
      BOOLEAN,
    ),
  ];
}
