// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8371) The lazy helpers of %IteratorPrototype% (§27.1.4: `map`, `filter`, `take`, `drop`, `flatMap`;
 * `dynamic-iterator-buffers.ts`: `chunks`, `windows`) in the
 * dynamic-value legalization. Each answers a helper object (`dynamic-iterator-helper-object.ts`) whose source is the
 * argument vector « iterator, next, callback » and whose count is that of the values its callback has seen, or what
 * remains of a limit; {@link LAZY_PULLS} is what its `next` does with the iterator below it.
 */
import type { LazyIteratorHelper } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { INDEX, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { flattenable } from "./dynamic-iterator-from.js";
import { chunks, pullChunk, pullWindow, windows } from "./dynamic-iterator-buffers.js";
import { naturalOrInfinite } from "./dynamic-iterator-counts.js";
import { afterChecks, direct, overCallback, visitor, type Helper } from "./dynamic-iterator-helper-calls.js";
import { overRecord, recordIn, stepBelow, withValue, type HelperStep } from "./dynamic-iterator-helper-object.js";
import { closeIterator, closingOnThrow } from "./dynamic-iterator-protocol.js";
import { truncatedNumber } from "./dynamic-number-steps.js";
import { argumentOf, operand } from "./dynamic-realm-calls.js";
import { F64, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

const lazyOverCallback = (name: LazyIteratorHelper): Helper =>
  overCallback(
    (b, { instr }, _visit, callback) =>
      (record) =>
        overRecord(b, instr, name, record, [callback]),
  );

/**
 * `take` and `drop`: ToIntegerOrInfinity of the limit, where NaN, a negative one and a finite one over 2^53 - 1 are the
 * RangeError; what the conversion throws and the RangeError both close the iterator, whose `next` is not read then.
 */
const lazyOverLimit =
  (name: LazyIteratorHelper): Helper =>
  (b, call) =>
  (r) => {
    const { instr, what, iterator } = call;
    const limit = operand(b, instr, call.args[0]);
    const slot = b.slot(`${what} limit`, INDEX);
    const [converted, remaining] = [b.fresh(), b.fresh()];
    return [
      ...limit.instrs,
      closingOnThrow(b, what, closeIterator(b, instr, what, iterator, "throw"), [
        ...truncatedNumber(b, instr, limit.value, converted),
        writeSlot(slot, converted),
      ]),
      readSlot(slot, remaining),
      ...afterChecks(
        b,
        call,
        [naturalOrInfinite(b, remaining, "limit")],
        direct(b, call, (record) => overRecord(b, instr, name, record, [], remaining)),
      )(r),
    ];
  };

/** The lazy helpers of %IteratorPrototype%. */
export const LAZY_HELPERS: Readonly<Record<LazyIteratorHelper, Helper>> = {
  map: lazyOverCallback("map"),
  filter: lazyOverCallback("filter"),
  take: lazyOverLimit("take"),
  drop: lazyOverLimit("drop"),
  flatMap: lazyOverCallback("flatMap"),
  chunks,
  windows,
};

type Pull = (step: HelperStep, source: IrValueId) => IrInstr[];

/**
 * A callback's helper: `then` of each value and the callback's answer on it, after which the count moves on. What
 * either throws closes the iterator below.
 */
const visited =
  (then: (step: HelperStep, value: IrValueId, answered: IrValueId) => IrInstr[]): Pull =>
  (step, source) => {
    const { b, instr, what, count } = step;
    const { instrs, record } = recordIn(b, source);
    const callback = argumentOf(b, source, 2);
    const [absent, index, answered, following] = Array.from({ length: 4 }, b.fresh);
    const visit = visitor(b, instr, what, callback.value, absent);
    const proceeds = (value: IrValueId): IrInstr[] => [
      readSlot(count, index),
      closingOnThrow(b, `${what} callback`, closeIterator(b, instr, what, record.iterator, "throw"), [
        ...visit(value, index, answered),
        ...then(step, value, answered),
      ]),
      ...successor(b, index, following),
      writeSlot(count, following),
    ];
    return [
      ...instrs,
      ...callback.instrs,
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...stepBelow(step, record, (answer) => withValue(b, answer, proceeds)),
    ];
  };

/** Where the remaining count is above 0, it less one and `some`, else `none`. */
function whereRemaining({ b, count }: HelperStep, some: IrInstr[], none: IrInstr[]): IrInstr[] {
  const [remaining, zero, above, one, less] = Array.from({ length: 5 }, b.fresh);
  return [
    readSlot(count, remaining),
    numberConst(0, zero),
    booleanOf("f64.lt", zero, remaining, above),
    statementIf(
      above,
      [
        numberConst(1, one),
        { kind: "binary", op: "f64.sub", lhs: remaining, rhs: one, result: less, resultType: F64 },
        writeSlot(count, less),
        ...some,
      ],
      none,
    ),
  ];
}

/** What a helper object of each lazy helper does with its `source` where it has no inner iterator. */
export const LAZY_PULLS: Readonly<Record<LazyIteratorHelper, Pull>> = {
  map: visited(({ settle }, _value, mapped) => settle(mapped)),
  filter: visited(({ b, instr, settle }, value, selected) => {
    const truth = b.fresh();
    return [b.intrinsic(instr, "js.value.to_boolean", [selected], truth), statementIf(truth, settle(value))];
  }),
  take: (step, source) => {
    const { b, instr, what, settle, finish } = step;
    const { instrs, record } = recordIn(b, source);
    return [
      ...instrs,
      ...whereRemaining(
        step,
        stepBelow(step, record, (answer) => withValue(b, answer, settle)),
        [...closeIterator(b, instr, what, record.iterator, "normal"), ...finish()],
      ),
    ];
  },
  drop: (step, source) => {
    const { instrs, record } = recordIn(step.b, source);
    return [
      ...instrs,
      ...stepBelow(step, record, (answer) => whereRemaining(step, [], withValue(step.b, answer, step.settle))),
    ];
  },
  flatMap: visited(({ b, instr, what, inner }, _value, mapped) => {
    const record = b.fresh();
    return [...flattenable(b, instr, what, mapped, false, record), writeSlot(inner, record)];
  }),
  chunks: pullChunk,
  windows: pullWindow,
};
