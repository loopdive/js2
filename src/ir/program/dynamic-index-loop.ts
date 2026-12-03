// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The one loop of the dynamic-value legalization: an f64 index counted up in its own slot of the function
 * (`ObjectStaticBuilders.slot`), for a built-in that visits a run-time number of elements: String.fromCharCode's
 * and Array.prototype.push's argument vector ({@link indexLoop}), Array.prototype.indexOf's elements
 * ({@link indexSearch}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { booleanConst } from "./dynamic-value-chains.js";
import { BOOLEAN, F64, numberConst } from "./dynamic-value-types.js";

type Builders = Pick<ObjectStaticBuilders, "fresh" | "branch" | "slot">;
const INDEX = { kind: "f64" } as const;
/** Instructions over the index `index` into the Boolean `result`. */
type IndexTest = (index: IrValueId, result: IrValueId) => IrInstr[];

const readSlot = (slotIndex: number, result: IrValueId): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  result,
  resultType: F64,
});

/** `for (index = start; index < end; index++) body(index)`, in the slot named `name`. */
export const indexLoop = (
  b: Builders,
  name: string,
  start: IrValueId,
  end: IrValueId,
  body: (index: IrValueId) => IrInstr[],
): IrInstr[] => countUp(b, b.slot(name, INDEX), start, end, { body });

/** The first index from `start` below `end` where `test` holds, else `end`, into `result`; in the slot named `name`. */
export function indexSearch(
  b: Builders,
  name: string,
  start: IrValueId,
  end: IrValueId,
  test: IndexTest,
  result: IrValueId,
): IrInstr[] {
  const slot = b.slot(name, INDEX);
  return [...countUp(b, slot, start, end, { until: test }), readSlot(slot, result)];
}

/** What the loop does at each index: run `body`, or stop where `until` holds (the condition's extension). */
type Visit = { readonly body: (index: IrValueId) => IrInstr[] } | { readonly until: IndexTest };

/** The loop over `slot` from `start` while below `end`, visiting each index by `visit`. */
function countUp(b: Builders, slot: number, start: IrValueId, end: IrValueId, visit: Visit): IrInstr[] {
  const write = (value: IrValueId): IrInstr => ({
    kind: "slot.write",
    slotIndex: slot,
    value,
    result: null,
    resultType: null,
  });
  const [one, check, inRange, index] = Array.from({ length: 4 }, b.fresh);
  const cond: IrInstr[] = [
    readSlot(slot, check),
    { kind: "binary", op: "f64.lt", lhs: check, rhs: end, result: inRange, resultType: BOOLEAN },
  ];
  let proceed = inRange;
  if ("until" in visit) {
    proceed = b.fresh();
    const unfound = (r: IrValueId): IrInstr[] => {
      const found = b.fresh();
      return [
        ...visit.until(check, found),
        { kind: "unary", op: "i32.eqz", rand: found, result: r, resultType: BOOLEAN },
      ];
    };
    cond.push(b.branch(inRange, unfound, (r) => [booleanConst(false, r)], proceed, BOOLEAN));
  }
  const steps = "body" in visit ? visit.body(index) : [];
  const next = b.fresh();
  return [
    numberConst(1, one),
    write(start),
    {
      kind: "while.loop",
      cond,
      condValue: proceed,
      body: [
        readSlot(slot, index),
        ...steps,
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        write(next),
      ],
      result: null,
      resultType: null,
    },
  ];
}
