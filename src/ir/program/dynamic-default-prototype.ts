// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9218) The body of a default prototype's shared function (`default-prototype-family.ts`). */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { defaultPrototype } from "./default-prototype-family.js";
import { bindsFunctions, boundFunctionTest, builtinMethodChain } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { unlessRevoked } from "./dynamic-proxy.js";
import { argumentOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { linksFunctionsToProxies } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { byLink } from "./prototype-chain-links.js";
import { byProxy } from "./proxy-dispatch.js";
import { targetOf } from "./proxy-target-checks.js";

/**
 * The running realm's prototype `id`; for a bound function or a proxy the answer for its target, whose realm is its
 * own (§7.3.24 GetFunctionRealm). A revoked proxy throws.
 */
export function defaultPrototypeFunction(
  b: ObjectStaticBuilders,
  call: Extract<IrInstr, { kind: "call" }>,
  id: string,
): IrInstr[] {
  const fn = call.args[0]!;
  const ofTarget =
    (target: IrValueId): Arm =>
    (r) => [defaultPrototype(call, id, target, r)];
  const ownRealms: Arm = (r) => b.realmIntrinsic(id, r);
  const ofBound = (record: IrValueId): Arm => {
    const target = argumentOf(b, record, 0);
    return (r) => [...target.instrs, ...ofTarget(target.value)(r)];
  };
  const ofFunction = bindsFunctions(b.program)
    ? builtinMethodChain(b, [() => boundFunctionTest(b, fn, ofBound)], ownRealms, CARRIER)
    : ownRealms;
  const ofProxy = (proxy: IrValueId): Arm => {
    const target = b.fresh();
    const forward: Arm = (r) => [...targetOf(proxy)(target), ...ofTarget(target)(r)];
    const ofTargets = unlessRevoked(b, call, proxy, "construct", () => forward, CARRIER);
    // (#9756) A function that inherits from a proxy has its own realm.
    return linksFunctionsToProxies(b.program) ? byLink(b, proxy, () => ofFunction, ofTargets, CARRIER) : ofTargets;
  };
  return byProxy(b, call, fn, ofProxy, () => ofFunction, CARRIER)(call.result!);
}
