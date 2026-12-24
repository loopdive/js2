// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The own keys of a proxy, by its internal methods alone (`ProxyArms`): (#8676) what each built-in of `OWN_KEY_LISTS`
 * makes of its [[OwnPropertyKeys]] (`dynamic-proxy-own-keys.ts`), and (#9007) whether it has one.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { OWN_KEY_LISTS, type OwnKeyListContract } from "../runtime/contracts/manifest.js";
import { appendAt, emptyArray } from "./dynamic-array-like.js";
import { descriptorFlag } from "./dynamic-descriptor-objects.js";
import { INDEX, writeSlot } from "./dynamic-index-loop.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, booleanConst, boxedBoolean, type Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { numberConst, statementIf } from "./dynamic-value-types.js";
import { ownPropertyOfKind, type OwnPropertyQuery } from "./own-property-guards.js";
import { forEachKey, type DescribeKey } from "./own-key-loop.js";

/** The proxy's [[GetOwnProperty]] of `key`, its trap included, which may answer that there is no such property. */
function ownDescriptor(b: ObjectStaticBuilders, instr: IrInstr, proxies: ProxyArms, proxy: IrValueId, key: IrValueId) {
  const descriptor = b.fresh();
  const absent = b.holds(instr, descriptor, ["undefined"]);
  const instrs = [...proxies.internal(instr, "getOwnPropertyDescriptor", proxy, [key], descriptor), ...absent.instrs];
  return { descriptor, instrs, isAbsent: absent.cond };
}

/** {@link ownDescriptor} of each key that has one. */
export const proxyDescriptor =
  (b: ObjectStaticBuilders, instr: IrInstr, proxies: ProxyArms, proxy: IrValueId): DescribeKey =>
  (key, then) => {
    const { descriptor, instrs, isAbsent } = ownDescriptor(b, instr, proxies, proxy, key);
    return [...instrs, statementIf(isAbsent, [], then(descriptor))];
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

/** The answer of `query` where its object holds `kind`, (#9007) a proxy's by its [[GetOwnProperty]]. */
export const ownsKeyOfKind =
  (b: ObjectStaticBuilders, instr: IrInstr, query: OwnPropertyQuery) =>
  (kind: CarrierKind, result: IrValueId): IrInstr[] => {
    if (kind !== "proxy") return ownPropertyOfKind(b, instr, b.program, query)(kind, result);
    const { object, key, enumerable } = query;
    const { descriptor, instrs, isAbsent } = ownDescriptor(b, instr, b.memberAccess.proxies!, object, key);
    const held: Arm = (r) =>
      enumerable ? descriptorFlag(b, instr, descriptor, "enumerable", r) : [booleanConst(true, r)];
    const owns: Arm = (r) => [...instrs, b.branch(isAbsent, (s) => [booleanConst(false, s)], held, r, BOOLEAN)];
    return boxedBoolean(b, instr, owns, result);
  };
