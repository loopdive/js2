// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * IterableToList (§7.4.15): the values an iterable yields as a fresh Array, all of them read before the first is used.
 *
 * (#9009) Reading an iterable asks every kind and iterator the program holds, which is too long to write in each
 * construction that lists one (an AggregateError's errors, a TypedArray's source), and those stand in turn in every
 * general `new`. So the program writes it once, as a shared function ({@link listedOrItself}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { emptyArray, unlessAppendedAtOnce } from "./dynamic-array-like.js";
import { byIterableKind, iteratorMethodOf, notIterable } from "./dynamic-for-of.js";
import { createIndex } from "./dynamic-index-operations.js";
import { forEachIterated, overIterable, type IterableConsumer, type Search } from "./dynamic-iterated-values.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { sharesConverting, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { sharedCall } from "./shared-function-family.js";
import { ITERABLE_LIST_HELPER } from "./to-primitive-variants.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The list of the values `values` yields. */
export const listOf = (b: ObjectStaticBuilders): IterableConsumer => ({
  over: (values) => (result) => {
    const zero = b.fresh();
    return [
      ...emptyArray(b, result),
      numberConst(0, zero),
      ...values(
        (value, index) => [createIndex(result, index, value)],
        (source, end, steps) =>
          unlessAppendedAtOnce(b, { source, from: zero, to: end, target: result, at: zero }, steps),
      ),
    ];
  },
});

/** The array-like that {@link listOf} leaves in place of its list, read from the object itself. */
export const itself =
  (object: IrValueId): Arm =>
  (r) => [carried(object, r)];

const sharesList = (b: ObjectStaticBuilders, value: IrValueId): boolean =>
  // One of a known kind leaves a loop shorter than the shared function, which the site writes.
  sharesConverting(b.program) && b.kinds.kindsOf(value).length > 1;

const sharedList = (instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr =>
  sharedCall(instr, ITERABLE_LIST_HELPER, [value], result, CARRIER);

/** The list, for `what`, of `value` where it has an `@@iterator`, looked for `byKind`, else `value` itself. */
function listed(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  what: string,
  byKind: (search: (kind: CarrierKind) => Arm) => Arm,
): Arm {
  const search: Search = (opened, lacking) =>
    byKind((kind) => iteratorMethodOf(b, instr, value, kind, what, opened, lacking(itself(value))));
  return overIterable(b, instr, what, value, search, listOf(b), itself);
}

/** The body of the shared function: {@link listed} of a value of any kind. */
export function iterableListFunction(b: ObjectStaticBuilders, call: Call): IrInstr[] {
  const [value] = call.args as [IrValueId];
  const what = "a list of values";
  return listed(b, call, value, what, (search) => byIterableKind(b, call, value, what, search))(call.result!);
}

/** {@link listed}, by the shared function where the program has it. */
export const listedOrItself = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  kind: CarrierKind,
  what: string,
): Arm =>
  sharesList(b, value) ? (r) => [sharedList(instr, value, r)] : listed(b, instr, value, what, (search) => search(kind));

/** The list of `value` for `what`, where one that is not iterable is GetIterator's TypeError. */
export function listOfIterable(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, what: string): Arm {
  if (!sharesList(b, value))
    return listOf(b).over((...consumer) => forEachIterated(b, instr, value, what, ...consumer));
  // A list is always a new Array, so the value itself, also NaN, is the answer for one without `@@iterator`.
  return (r) => {
    const [list, same] = [b.fresh(), b.fresh()];
    return [
      sharedList(instr, value, list),
      realmCall("js.object.same-value", [list, value], same),
      b.branch(same, notIterable(b, instr), (s) => [carried(list, s)], r, CARRIER),
    ];
  };
}
