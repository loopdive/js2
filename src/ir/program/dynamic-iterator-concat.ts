// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8361) Iterator.concat (§27.1.3.2.1) in the dynamic-value legalization: the list of its iterables, checked as it is
 * called ({@link iterablesOf}), and the step of its helper object that opens the next one ({@link openNext}). The object
 * and its `next` are the lazy helpers' (`dynamic-lazy-iterators.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { appendAt, elementAt, emptyArray } from "./dynamic-array-like.js";
import { iteratorMethod } from "./dynamic-for-of.js";
import { INDEX, callArguments, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { iterableObject, openIterator } from "./dynamic-iterator-from.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const CONCAT = "Iterator.concat";

/** The realm array « method, iterable, … » of the arguments: each an Object, with its @@iterator, a function. */
export function iterablesOf(b: ObjectStaticBuilders, call: BuiltinCall) {
  const { instr } = call;
  const [list, count, zero] = [b.fresh(), b.fresh(), b.fresh()];
  const end = b.slot(`${CONCAT} list end`, INDEX);
  const notIterable: Arm = (r) => typeErrorAnswer(b, instr, `${CONCAT} item is not iterable`, r);
  const callable = (method: IrValueId): Arm => {
    const test = b.holds(instr, method, ["function"]);
    return (r) => [...test.instrs, b.branch(test.cond, (s) => [carried(method, s)], notIterable, r, CARRIER)];
  };
  const items = callArguments(b, `${CONCAT} index`, call, count);
  const instrs = [
    ...emptyArray(b, list),
    numberConst(0, zero),
    writeSlot(end, zero),
    items.count,
    ...items.each((item) => {
      const method = b.fresh();
      const checked = (kind: CarrierKind): Arm => iteratorMethod(b, instr, item, kind, CONCAT, callable, notIterable);
      return [
        ...iterableObject(b, instr, CONCAT, item, false, checked, method),
        ...appendAt(b, end, list, method),
        ...appendAt(b, end, list, item),
      ];
    }),
  ];
  return { list, instrs };
}

/**
 * The iterable of `list` at the position `count` holds opened: its iterator's record into the slot `inner`, and `count`
 * past it; `ended` where there is none left.
 */
export function openNext(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  list: IrValueId,
  { count, inner }: { readonly count: number; readonly inner: number },
  ended: IrInstr[],
): IrInstr[] {
  const [position, boxed, length, more, method] = Array.from({ length: 5 }, b.fresh);
  const [second, iterable, following, record] = Array.from({ length: 4 }, b.fresh);
  // The list's own `length`: a Number.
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
        ...elementAt(b, list, position, method),
        ...successor(b, position, second),
        ...elementAt(b, list, second, iterable),
        ...successor(b, second, following),
        writeSlot(count, following),
        ...openIterator(b, instr, CONCAT, iterable, method, record),
        writeSlot(inner, record),
      ],
      ended,
    ),
  ];
}
