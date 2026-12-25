// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The entries of a keyed collection in the dynamic-value legalization, over the realm's storage
 * (`js.object.collection-*`, `realm-collection-bodies.ts`): the storage finds an entry by SameValue, so every key
 * passes {@link canonicalKey} first, which makes that SameValueZero.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { slotLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";

/** `key` with -0 as +0 into `result` (§24.1.3.9 step 5): the one difference between SameValue and SameValueZero. */
export function canonicalKey(b: ObjectStaticBuilders, instr: IrInstr, key: IrValueId, result: IrValueId): IrInstr[] {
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

/** The entry of the canonical `key` in `collection`: its `index` (negative for none) and whether it is `present`. */
export function findEntry(b: ObjectStaticBuilders, collection: IrValueId, key: IrValueId, present = b.fresh()) {
  const [index, zero] = [b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [
    realmCall("js.object.collection-find", [collection, key], index),
    numberConst(0, zero),
    booleanOf("f64.ge", index, zero, present),
  ];
  return { index, present, instrs };
}
export type FoundEntry = ReturnType<typeof findEntry>;

/** The entry of `value` in `collection` ({@link findEntry}) and its canonical `key`. */
export function entryOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  collection: IrValueId,
  value: IrValueId,
  present = b.fresh(),
) {
  const key = b.fresh();
  const entry = findEntry(b, collection, key, present);
  return { ...entry, key, instrs: [...canonicalKey(b, instr, value, key), ...entry.instrs] };
}

/**
 * `step` of the index of each live entry of `collection` once, in insertion order, with the entries added while it
 * runs. The storage answers the first live entry behind a place (-1 at the end), so a deleted entry is passed over. The
 * place behind the current entry is taken before `step`, which may make the entries move.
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
  const after = b.fresh();
  return [
    numberConst(0, zero),
    nextFrom(zero, first),
    ...slotLoop(
      b,
      b.slot(`${what} index`, { kind: "f64" }),
      first,
      (index, live) => [booleanOf("f64.ge", index, zero, live)],
      (index, next) => [
        realmCall("js.object.collection-after", [collection, index], after),
        ...step(index),
        ...(stop === undefined
          ? [nextFrom(after, next)]
          : [
              b.branch(
                stop,
                (r) => [numberConst(-1, r)],
                (r) => [nextFrom(after, r)],
                next,
                F64,
              ),
            ]),
      ],
    ),
  ];
}
