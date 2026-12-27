// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { OPAQUE, type IrInstrKind, type Operations } from "./operation.js";

/** The protocol of iterators: each step but the look at its result calls a function of the iterator. */
export const ITERATOR_OPERATIONS: Operations<Extract<IrInstrKind, `iter.${string}`> | "forof.iter"> = {
  "iter.new": { operands: { iterable: OPAQUE }, runsCode: true, backends: [] },
  "iter.next": { operands: { iter: OPAQUE }, runsCode: true, backends: [] },
  "iter.done": { operands: { resultObj: OPAQUE }, result: "i32", reads: "any", backends: [] },
  "iter.value": { operands: { resultObj: OPAQUE }, reads: "any", backends: [] },
  "iter.return": { operands: { iter: OPAQUE }, result: "none", runsCode: true, backends: [] },
  "forof.iter": {
    operands: { iterable: OPAQUE },
    result: "none",
    runsCode: true,
    buffers: { body: true },
    slots: { iterSlot: true, resultSlot: true, elementSlot: true },
    backends: [],
  },
};

/** Functions that stop and go on later, or fill a buffer in slots of their own. Other code runs meanwhile. */
export const SUSPENSIONS: Operations<Extract<IrInstrKind, "await" | `${"async" | "gen"}.${string}`>> = {
  await: { operands: { operand: OPAQUE }, runsCode: true, control: true, backends: [] },
  "async.return": {
    operands: { value: { fate: "returned" } },
    reads: "any",
    writes: "any",
    control: true,
    backends: [],
  },
  "async.throw": { operands: { reason: OPAQUE }, runsCode: true, control: true, backends: [] },
  "gen.start": { operands: { operand: OPAQUE }, runsCode: true, control: true, backends: [] },
  "gen.yield": { operands: { operand: OPAQUE }, runsCode: true, control: true, backends: [] },
  "gen.push": { operands: { value: OPAQUE }, result: "none", runsCode: true, anySlots: true, backends: [] },
  "gen.epilogue": { operands: {}, runsCode: true, anySlots: true, backends: [] },
  "gen.yieldStar": { operands: { inner: OPAQUE }, result: "none", runsCode: true, anySlots: true, backends: [] },
  "gen.setReturn": { operands: { value: OPAQUE }, result: "none", runsCode: true, anySlots: true, backends: [] },
};
