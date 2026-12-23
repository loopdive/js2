// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { REVOKER_ID } from "../../shared/contracts/proxy.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { anonymousBuiltin } from "./dynamic-function-methods.js";
import { proxyCreate } from "./dynamic-proxy.js";
import { namedKey, realmCall } from "./dynamic-realm-calls.js";
import { numberConst } from "./dynamic-value-types.js";

/** §28.2.2.1 Proxy.revocable. Each pair gets a fresh function capturing only its own proxy. */
export function revocable(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [proxy, revoke, word] = Array.from({ length: 3 }, b.fresh);
  const p = namedKey(b, "proxy"),
    r = namedKey(b, "revoke");
  return [
    ...proxyCreate(b, instr, args, proxy),
    ...anonymousBuiltin(b, instr, { id: REVOKER_ID, length: 0 }, [proxy], revoke),
    realmCall("js.object.create-default", [], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...p.instrs,
    realmCall("js.object.define-data", [result, p.key, proxy, word]),
    ...r.instrs,
    realmCall("js.object.define-data", [result, r.key, revoke, word]),
  ];
}

/** Repeated calls store the same absent marker without observing the receiver or arguments. */
export function revokeProxy(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  return [
    b.intrinsic(instr, "js.value.undefined", [], result),
    realmCall("js.object.proxy-revoke", [args[0]!, result]),
  ];
}
