// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { REALM_BRAND } from "../../shared/contracts/realm-brands.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind } from "./builtin-method-algorithms.js";
import { brandedRecord } from "./dynamic-builtin-methods.js";
import { tagOr } from "./dynamic-object-tag.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { proxyGet } from "./dynamic-proxy.js";
import { liveProxyBase } from "./dynamic-proxy-invocation.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried, type Arm } from "./dynamic-value-chains.js";
import { objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";

/**
 * (#8376) §20.1.3.6 Object.prototype.toString of `proxy` into `result`, a carrier: IsArray and IsCallable of the
 * ultimate target name the builtinTag (a proxy has no other internal slot of its target; (#8254) a revoked one on the
 * way there throws), then the proxy's [[Get]] reads @@toStringTag, which the realm holds of every target.
 */
export function proxyTag(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, result: IrValueId): IrInstr[] {
  const { base, instrs } = liveProxyBase(b, instr, proxy, "IsArray");
  const [builtin, tag] = [b.fresh(), b.fresh()];
  const named =
    (name: string): Arm =>
    (r) => {
      const text = b.fresh();
      return [b.text(`[object ${name}]`, text), carried(text, r)];
    };
  // (#9795) An arguments object whose prototype became a proxy is of the proxy kind and still an arguments object.
  const unlessArray = b.program.objects.argumentsObjects
    ? brandedRecord(b, proxy, REALM_BRAND.arguments, named("Arguments"), named("Object"))
    : named("Object");
  const builtinTag = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "function") return named("Function")(r);
    const array = b.fresh();
    return [...arrayBrandOfKind(b, base, kind)(array), b.branch(array, named("Array"), unlessArray, r, CARRIER)];
  };
  const ordinaryGet =
    (key: IrValueId) =>
    (target: IrValueId): Arm =>
    (r) => [realmCall("js.object.get", [target, key, proxy], r)];
  const targets = objectKinds(b.admitted).filter((kind) => kind !== "proxy");
  return [
    ...instrs,
    ...b.kindChain(instr, base, builtin, builtinTag, targets, CARRIER),
    ...tagOr(
      b,
      instr,
      (key, r) => proxyGet(b, instr, proxy, key, proxy, false, ordinaryGet(key))(r),
      (r) => [b.intrinsic(instr, "js.value.as_string", [builtin], r)],
      tag,
    ),
    carried(tag, result),
  ];
}
