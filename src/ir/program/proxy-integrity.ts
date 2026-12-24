// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8902) SetIntegrityLevel (§7.3.15) of a proxy after its [[PreventExtensions]], by its internal methods alone. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { hasField } from "./dynamic-descriptor-objects.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { defineOnProxy } from "./dynamic-define-property.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dataObject } from "./dynamic-realm-calls.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { booleanConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import { proxyDescriptor, proxyKeyList } from "./proxy-key-lists.js";

/** Seals the own properties of `proxy`, and where `frozen` makes its data properties read-only; then `proxy`. */
export function proxyIntegrity(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxies: ProxyArms,
  proxy: IrValueId,
  frozen: boolean,
): IrInstr[] {
  const unset = b.fresh();
  const define = (key: IrValueId, fields: readonly string[]): IrInstr[] => {
    const attributes = b.fresh();
    const cleared = fields.map((name) => [name, unset] as const);
    return [
      ...dataObject(b, cleared, attributes, "js.object.create-null"),
      ...defineOnProxy(b, instr, proxies, proxy, key, attributes)(b.fresh()),
    ];
  };
  const seal = (key: IrValueId) => define(key, ["configurable"]);
  // A data descriptor is a complete one, so it has the field `writable`, which an accessor's has not.
  const freeze = (key: IrValueId) =>
    proxyDescriptor(
      b,
      instr,
      proxies,
      proxy,
    )(key, (descriptor) => {
      const isData = b.fresh();
      return [
        ...hasField(b, descriptor, "writable", isData).instrs,
        statementIf(isData, define(key, ["configurable", "writable"]), seal(key)),
      ];
    });
  return [
    ...boxedBoolean(b, instr, (r) => [booleanConst(false, r)], unset),
    ...forEachKey(
      b,
      instr,
      "integrity key",
      proxyKeyList(b, instr, proxies, proxy, "js.object.own-keys"),
      frozen ? freeze : seal,
    ),
  ];
}
