// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8676) The own-key lists of a proxy (`OWN_KEY_LISTS`): what each built-in makes of its [[OwnPropertyKeys]]
 * (`dynamic-proxy-own-keys.ts`), by its internal methods alone (`ProxyArms`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { OWN_KEY_LISTS, type OwnKeyListContract } from "../runtime/contracts/manifest.js";
import { appendAt, createDataProperty, emptyArray } from "./dynamic-array-like.js";
import { forEachEnumerableOwn } from "./dynamic-copy-properties.js";
import { describedBy } from "./dynamic-define-property.js";
import { descriptorFlag, toPropertyDescriptor } from "./dynamic-descriptor-objects.js";
import { INDEX, writeSlot } from "./dynamic-index-loop.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey, type DescribeKey } from "./own-key-loop.js";

/** The proxy's [[GetOwnProperty]] of each key, its trap included, which may answer that there is no such property. */
export const proxyDescriptor =
  (b: ObjectStaticBuilders, instr: IrInstr, proxies: ProxyArms, proxy: IrValueId): DescribeKey =>
  (key, then) => {
    const descriptor = b.fresh();
    const absent = b.holds(instr, descriptor, ["undefined"]);
    return [
      ...proxies.internal(instr, "getOwnPropertyDescriptor", proxy, [key], descriptor),
      ...absent.instrs,
      statementIf(absent.cond, [], then(descriptor)),
    ];
  };

/**
 * The own-key list `contract` of a proxy, as a new realm array: its keys, of them the strings or the Symbols
 * (GetOwnPropertyKeys), or the strings whose own property is enumerable (EnumerableOwnProperties, key).
 */
export function proxyKeyList(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxies: ProxyArms,
  proxy: IrValueId,
  contract: OwnKeyListContract,
): Arm {
  const all: Arm = (r) => proxies.internal(instr, "ownKeys", proxy, [], r);
  const { keys } = OWN_KEY_LISTS[contract];
  if (keys === "all") return all;
  const describe = proxyDescriptor(b, instr, proxies, proxy);
  return (r) => {
    const zero = b.fresh();
    const count = b.slot("listed keys", INDEX);
    const list = (key: IrValueId) => appendAt(b, count, r, key);
    const listEnumerable = (key: IrValueId) =>
      describe(key, (descriptor) => {
        const enumerable = b.fresh();
        return [
          ...descriptorFlag(b, instr, descriptor, "enumerable", enumerable),
          statementIf(enumerable, list(key), []),
        ];
      });
    return [
      ...emptyArray(b, r),
      numberConst(0, zero),
      writeSlot(count, zero),
      ...forEachKey(b, instr, "proxy key", all, (key) => {
        const wanted = b.holds(instr, key, [keys === "symbols" ? "symbol" : "string"]);
        const listed = keys === "enumerable-strings" ? listEnumerable : list;
        return [...wanted.instrs, statementIf(wanted.cond, listed(key), [])];
      }),
    ];
  };
}

/**
 * (#9082) ObjectDefineProperties' steps 2-4 (§20.1.2.3.1) for a proxy of descriptors: `result`, a new object with the
 * ToPropertyDescriptor of each of its own enumerable properties under that key.
 */
export function proxyDescriptors(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxy: IrValueId,
  result: IrValueId,
): IrInstr[] {
  b.kinds.learn(result, ["object"]);
  return [
    realmCall("js.object.create-null", [], result),
    ...forEachEnumerableOwn(b, instr, proxy, "Object.defineProperties", (attributes, key) => {
      const record = b.fresh();
      const described = describedBy(b, instr, attributes, (r) => toPropertyDescriptor(b, attributes, r));
      return [...described(record), ...createDataProperty(b, result, key, record)];
    }),
  ];
}
