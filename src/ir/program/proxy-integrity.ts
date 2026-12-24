// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8902) SetIntegrityLevel (§7.3.15) of a proxy after its [[PreventExtensions]], and (#9082) TestIntegrityLevel
 * (§7.3.16), by its internal methods alone.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { descriptorFlag, hasField } from "./dynamic-descriptor-objects.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { defineOnProxy } from "./dynamic-define-property.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { dataObject } from "./dynamic-realm-calls.js";
import { boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst, statementIf } from "./dynamic-value-types.js";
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

/**
 * TestIntegrityLevel of `proxy`: not extensible, and no own property is configurable or, where `frozen`, a writable
 * data property. The keys after the first such property are not read.
 */
export const proxyHasIntegrity =
  (b: ObjectStaticBuilders, instr: IrInstr, proxies: ProxyArms, proxy: IrValueId, frozen: boolean): Arm =>
  (result) => {
    const holds = b.slot("integrity holds", { kind: "i32" });
    const set = (value: boolean): IrInstr[] => {
      const constant = b.fresh();
      return [booleanConst(value, constant), writeSlot(holds, constant)];
    };
    const failing = (descriptor: IrValueId, fields: readonly string[]): IrInstr[] =>
      fields.flatMap((field) => {
        const flag = b.fresh();
        return [...descriptorFlag(b, instr, descriptor, field, flag), statementIf(flag, set(false), [])];
      });
    const testKey = (key: IrValueId): IrInstr[] => {
      const held = b.fresh();
      const describe = proxyDescriptor(b, instr, proxies, proxy);
      return [
        readSlot(holds, held, BOOLEAN),
        statementIf(
          held,
          describe(key, (descriptor) => failing(descriptor, frozen ? ["configurable", "writable"] : ["configurable"])),
          [],
        ),
      ];
    };
    const extensible = b.fresh();
    const keys = proxyKeyList(b, instr, proxies, proxy, "js.object.own-keys");
    return [
      ...proxies.internal(instr, "isExtensible", proxy, [], extensible),
      b.branch(
        extensible,
        (r) => [booleanConst(false, r)],
        (r) => [...set(true), ...forEachKey(b, instr, "tested key", keys, testKey), readSlot(holds, r, BOOLEAN)],
        result,
        BOOLEAN,
      ),
    ];
  };
