// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The one loop of the dynamic-value legalization: an f64 index counted up in its own slot of the function
 * (`ObjectStaticBuilders.indexSlot`), for a built-in that visits a run-time number of elements: String.fromCharCode's
 * and Array.prototype.push's argument vector, Array.prototype.indexOf's elements.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { booleanConst } from "./dynamic-value-chains.js";
import { BOOLEAN, F64, numberConst } from "./dynamic-value-types.js";

/** An early exit: `test(index)` into a Boolean that stops the loop at `index`, which is then read into `stopped`. */
interface Until {
  readonly test: (index: IrValueId, result: IrValueId) => IrInstr[];
  readonly stopped: IrValueId;
}

/** `for (index = start; index < end && !until.test(index); index++) body(index)`, in the slot named `name`. */
export function indexLoop(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "indexSlot">,
  name: string,
  start: IrValueId,
  end: IrValueId,
  body: (index: IrValueId) => IrInstr[],
  until?: Until,
): IrInstr[] {
  const slot = b.indexSlot(name);
  const read = (result: IrValueId): IrInstr => ({ kind: "slot.read", slotIndex: slot, result, resultType: F64 });
  const write = (value: IrValueId): IrInstr => ({
    kind: "slot.write",
    slotIndex: slot,
    value,
    result: null,
    resultType: null,
  });
  const [one, check, inRange, index] = Array.from({ length: 4 }, b.fresh);
  const proceed = until === undefined ? inRange : b.fresh();
  const unfound =
    (test: Until["test"]) =>
    (r: IrValueId): IrInstr[] => {
      const found = b.fresh();
      return [...test(check, found), { kind: "unary", op: "i32.eqz", rand: found, result: r, resultType: BOOLEAN }];
    };
  const cond: IrInstr[] = [
    read(check),
    { kind: "binary", op: "f64.lt", lhs: check, rhs: end, result: inRange, resultType: BOOLEAN },
    ...(until === undefined
      ? []
      : [b.branch(inRange, unfound(until.test), (r) => [booleanConst(false, r)], proceed, BOOLEAN)]),
  ];
  const steps = body(index);
  const next = b.fresh();
  return [
    numberConst(1, one),
    write(start),
    {
      kind: "while.loop",
      cond,
      condValue: proceed,
      body: [
        read(index),
        ...steps,
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        write(next),
      ],
      result: null,
      resultType: null,
    },
    ...(until === undefined ? [] : [read(until.stopped)]),
  ];
}
