// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8361) Iterator.concat (§27.1.3.2.1) in the dynamic-value legalization: a helper object whose source is the realm array
 * « method, iterable, … » of its arguments, checked as it is called, and whose count is the position of the next one to
 * open.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { createArrayIterator } from "./dynamic-array-iterators.js";
import { appendAt, emptyArray } from "./dynamic-array-like.js";
import { iterationByMethod, symbolMethodOf, type Iterated } from "./dynamic-for-of.js";
import { getIndex } from "./dynamic-index-operations.js";
import { INDEX, callArguments, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { helperObject, pairOf, type HelperStep } from "./dynamic-iterator-helper-object.js";
import { recordOf } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, article, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const CONCAT = "Iterator.concat";

/** The kinds of the objects whose @@iterator the realm reads. */
const isIterable = (kind: CarrierKind): boolean => isOrdinaryObject(kind) || kind === "function";

/** The @@iterator of `item` into `result`: `item` must be an Object and the method callable, else the TypeError. */
function openMethod(b: ObjectStaticBuilders, instr: IrInstr, item: IrValueId, result: IrValueId): IrInstr[] {
  const notIterable: Arm = (r) => typeErrorAnswer(b, instr, `${CONCAT} item is not iterable`, r);
  const callable = (method: IrValueId): Arm => {
    const test = b.callable(instr, method);
    return (r) => [...test.instrs, b.branch(test.cond, (s) => [carried(method, s)], notIterable, r, CARRIER)];
  };
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (isIterable(kind)) return symbolMethodOf(b, instr, item, kind, CONCAT, "iterator", callable, notIterable)(r);
    return IS_OBJECT[kind] ? b.abort(instr, `${CONCAT} over ${article(kind)}`, r) : notIterable(r);
  };
  return b.kindChain(instr, item, result, arm, b.kinds.kindsOf(item), CARRIER);
}

/** Iterator.concat: its arguments' methods are read in order, then its helper object is made. */
export function iteratorConcat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const [list, count, zero] = [b.fresh(), b.fresh(), b.fresh()];
  const end = b.slot(`${CONCAT} list end`, INDEX);
  const items = callArguments(b, `${CONCAT} index`, call, count);
  return [
    ...emptyArray(b, list),
    numberConst(0, zero),
    writeSlot(end, zero),
    items.count,
    ...items.each((item) => {
      const method = b.fresh();
      return [
        ...openMethod(b, instr, item, method),
        ...appendAt(b, end, list, method),
        ...appendAt(b, end, list, item),
      ];
    }),
    ...helperObject(b, instr, "concat", list)(result),
  ];
}

/** The record of the iterator `method`, the @@iterator {@link openMethod} read of `iterable`, answers, into `result`. */
function openIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  iterable: IrValueId,
  method: IrValueId,
  result: IrValueId,
): IrInstr[] {
  // An array's or a TypedArray's default iterator has no record: it is made here.
  const opened: Iterated = (_values, _family, read) =>
    pairOf(b, read?.() ?? recordOf(b, (r) => createArrayIterator(b, iterable, "values", r)));
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    iterationByMethod(b, instr, iterable, kind, CONCAT, opened, method)(r);
  return b.kindChain(instr, iterable, result, arm, b.kinds.kindsOf(iterable).filter(isIterable), CARRIER);
}

/** What `concat`'s helper object does without an inner iterator: it opens the next of `list`, or is done. */
export function openNext({ b, instr, count, inner, finish }: HelperStep, list: IrValueId): IrInstr[] {
  const [position, boxed, length, more, method] = Array.from({ length: 5 }, b.fresh);
  const [second, iterable, following, record] = Array.from({ length: 4 }, b.fresh);
  const end = getNamed(b, list, "length", boxed);
  return [
    readSlot(count, position),
    ...end.instrs,
    end.get,
    b.intrinsic(instr, "js.number.unbox", [boxed], length),
    booleanOf("f64.lt", position, length, more),
    statementIf(
      more,
      [
        ...getIndex(b, list, position, method),
        ...successor(b, position, second),
        ...getIndex(b, list, second, iterable),
        ...successor(b, second, following),
        writeSlot(count, following),
        ...openIterator(b, instr, iterable, method, record),
        writeSlot(inner, record),
      ],
      finish(),
    ),
  ];
}
