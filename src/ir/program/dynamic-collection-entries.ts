// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The entries of a keyed collection in the dynamic-value legalization, over the realm's storage
 * (`js.object.collection-*`, `realm-collection-bodies.ts`): the storage finds an entry by SameValue, so every key
 * passes {@link canonicalKey} first, which makes that SameValueZero.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { slotLoop, successor } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

/** `key` with -0 as +0 into `result` (§24.1.3.9 step 5): the one difference between SameValue and SameValueZero. */
function canonicalKey(b: ObjectStaticBuilders, instr: IrInstr, key: IrValueId, result: IrValueId): IrInstr[] {
  const kinds = b.kinds.kindsOf(key);
  if (!kinds.includes("number")) return [carried(key, result)];
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "number") return [carried(key, r)];
    const [number, zero, sum] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...b.toNumber(instr, key, number),
      numberConst(0, zero),
      { kind: "binary", op: "f64.add", lhs: number, rhs: zero, result: sum, resultType: F64 },
      b.intrinsic(instr, "js.number.box", [sum], r),
    ];
  };
  return b.answeringProxies.kindChain(
    instr,
    key,
    result,
    arm,
    ["number", ...kinds.filter((kind) => kind !== "number")],
    CARRIER,
  );
}

/**
 * The entry of `value` in `collection`: its canonical `key`, its `index` (negative for none) and whether it is
 * `present`.
 */
export function entryOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  collection: IrValueId,
  value: IrValueId,
  present = b.fresh(),
) {
  const [key, index, zero] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    key,
    index,
    present,
    instrs: [
      ...canonicalKey(b, instr, value, key),
      realmCall("js.object.collection-find", [collection, key], index),
      numberConst(0, zero),
      booleanOf("f64.ge", index, zero, present),
    ],
  };
}

/**
 * `step` of the index of each live entry of `collection` once, in insertion order, with the entries added while it
 * runs. The storage answers the next live index at or after one (-1 at the end), so a deleted entry is passed over.
 * `stop`: a Boolean `step` defines; where it holds, that entry is the last.
 */
export function forEachEntry(
  b: ObjectStaticBuilders,
  what: string,
  collection: IrValueId,
  step: (index: IrValueId) => IrInstr[],
  stop?: IrValueId,
): IrInstr[] {
  const [zero, first] = [b.fresh(), b.fresh()];
  const nextFrom = (from: IrValueId, r: IrValueId) => realmCall("js.object.collection-next", [collection, from], r);
  const following = (index: IrValueId, next: IrValueId): IrInstr[] => {
    const after = b.fresh();
    return [...successor(b, index, after), nextFrom(after, next)];
  };
  return [
    numberConst(0, zero),
    nextFrom(zero, first),
    ...slotLoop(
      b,
      b.slot(`${what} index`, { kind: "f64" }),
      first,
      (index, live) => [booleanOf("f64.ge", index, zero, live)],
      (index, next) => [
        ...step(index),
        ...(stop === undefined
          ? following(index, next)
          : [
              b.branch(
                stop,
                (r) => [numberConst(-1, r)],
                (r) => following(index, r),
                next,
                F64,
              ),
            ]),
      ],
    ),
  ];
}
