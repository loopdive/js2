// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind } from "./builtin-method-algorithms.js";
import { tagOr } from "./dynamic-object-tag.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { proxyGet } from "./dynamic-proxy.js";
import { proxyBase } from "./dynamic-proxy-invocation.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried } from "./dynamic-value-chains.js";
import { objectKinds, type CarrierKind } from "./dynamic-value-kinds.js";

/**
 * (#8376) §20.1.3.6 Object.prototype.toString of `proxy` into `result`, a carrier: IsArray and IsCallable of the
 * ultimate target name the builtinTag (a proxy has no other internal slot of its target; no program revokes one:
 * the realm cannot call Proxy.revocable), then the proxy's [[Get]] reads @@toStringTag, which the realm holds of every
 * target.
 */
export function proxyTag(b: ObjectStaticBuilders, instr: IrInstr, proxy: IrValueId, result: IrValueId): IrInstr[] {
  if (!b.admitted.includes("symbol"))
    return b.abort(instr, "Object.prototype.toString of a Proxy in a program that does not name 'Symbol'", result);
  const { base, instrs } = proxyBase(b, instr, proxy);
  const [builtin, tag] = [b.fresh(), b.fresh()];
  const named = (name: string, r: IrValueId): IrInstr[] => {
    const text = b.fresh();
    return [b.text(`[object ${name}]`, text), carried(text, r)];
  };
  const builtinTag = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "function") return named("Function", r);
    const array = b.fresh();
    return [
      ...arrayBrandOfKind(b, base, kind)(array),
      b.branch(
        array,
        (s) => named("Array", s),
        (s) => named("Object", s),
        r,
        CARRIER,
      ),
    ];
  };
  const targets = objectKinds(b.admitted).filter((kind) => kind !== "proxy");
  return [
    ...instrs,
    ...b.kindChain(instr, base, builtin, builtinTag, targets, CARRIER),
    ...tagOr(
      b,
      instr,
      (key, r) =>
        proxyGet(b, instr, proxy, key, proxy, r, (target) => (s) => [
          realmCall("js.object.get", [target, key, proxy], s),
        ]),
      (r) => [b.intrinsic(instr, "js.value.as_string", [builtin], r)],
      tag,
    ),
    carried(tag, result),
  ];
}
