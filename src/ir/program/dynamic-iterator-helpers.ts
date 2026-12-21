// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) The iterator helpers that consume their iterator before they answer (§27.1.4: `every`, `find`, `forEach`,
 * `reduce`, `some`, `toArray`) in the dynamic-value legalization, over the iterator protocol
 * (`dynamic-iterator-protocol.ts`) and the steps all helpers share (`dynamic-iterator-helper-calls.ts`).
 */
import type { EagerIteratorHelper } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { createDataElement, emptyArray } from "./dynamic-array-like.js";
import { readSlot, VALUE, writeSlot } from "./dynamic-index-loop.js";
import { direct, withCallback, type Helper } from "./dynamic-iterator-helper-calls.js";
import { closeIterator, forEachIteratorValue } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { passedArgument, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, carried, statementIf } from "./dynamic-value-types.js";

const FLAG = { kind: "i32" } as const;

/**
 * `every`, `find` and `some`: the first value whose callback's answer is `stopsOn` under ToBoolean closes the iterator
 * and answers `found` of it; none answers `missed`.
 */
const search = (
  stopsOn: boolean,
  found: (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId) => Arm,
  missed: (b: ObjectStaticBuilders, instr: IrInstr) => Arm,
): Helper =>
  withCallback((b, { instr, what }, visit) => (record) => (r) => {
    const [stopped, answered] = [b.slot(`${what} stopped`, FLAG), b.slot(`${what} answer`, VALUE)];
    const [absent, closes] = [b.fresh(), b.fresh()];
    const step = (value: IrValueId, count: IrValueId): IrInstr[] => {
      const [answer, truth, stop, picked] = Array.from({ length: 4 }, b.fresh);
      const stops = [...found(b, instr, value)(picked), writeSlot(answered, picked), writeSlot(stopped, stop)];
      return [
        ...visit(value, count, answer),
        b.intrinsic(instr, "js.value.to_boolean", [answer], truth),
        booleanConst(true, stop),
        statementIf(truth, stopsOn ? stops : [], stopsOn ? [] : stops),
      ];
    };
    return [
      ...missed(b, instr)(absent),
      writeSlot(answered, absent),
      ...forEachIteratorValue(b, instr, what, record, step, stopped),
      readSlot(stopped, closes, BOOLEAN),
      statementIf(closes, closeIterator(b, instr, what, record.iterator, "normal")),
      readSlot(answered, r, CARRIER),
    ];
  });

/** The Boolean `value`, a search's answer. */
const answers =
  (value: boolean) =>
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) => {
    const flag = b.fresh();
    return [booleanConst(value, flag), b.intrinsic(instr, "js.boolean.box", [flag], r)];
  };
const undefinedAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];

const forEach = withCallback((b, { instr, what }, visit) => (record) => (r) => [
  ...forEachIteratorValue(b, instr, what, record, (value, count) => visit(value, count, b.fresh())),
  ...undefinedAnswer(b, instr)(r),
]);

/** The accumulator starts as the initial value where the call passes one, else as the first value: none is the TypeError. */
const reduce = withCallback((b, call, visit) => (record) => (r) => {
  const { instr, what } = call;
  const [seeded, accumulator] = [b.slot(`${what} seeded`, FLAG), b.slot(`${what} accumulator`, VALUE)];
  const [passed, holds] = [b.fresh(), b.fresh()];
  const initial = passedArgument(b, call, 1, passed);
  const step = (value: IrValueId, count: IrValueId): IrInstr[] => {
    const [later, first, previous, answer] = Array.from({ length: 4 }, b.fresh);
    return [
      readSlot(seeded, later, BOOLEAN),
      statementIf(
        later,
        [
          readSlot(accumulator, previous, CARRIER),
          ...visit(value, count, answer, [previous]),
          writeSlot(accumulator, answer),
        ],
        [writeSlot(accumulator, value), booleanConst(true, first), writeSlot(seeded, first)],
      ),
    ];
  };
  return [
    ...initial.instrs,
    writeSlot(seeded, passed),
    writeSlot(accumulator, initial.value),
    ...forEachIteratorValue(b, instr, what, record, step),
    readSlot(seeded, holds, BOOLEAN),
    b.branch(
      holds,
      (s) => [readSlot(accumulator, s, CARRIER)],
      (s) => typeErrorAnswer(b, instr, `${what} of an empty iterator with no initial value`, s),
      r,
      CARRIER,
    ),
  ];
});

const toArray: Helper = (b, call) =>
  direct(b, call, (record) => (r) => [
    ...emptyArray(b, r),
    ...forEachIteratorValue(b, call.instr, call.what, record, (value, count) => createDataElement(b, r, count, value)),
  ]);

export const EAGER_HELPERS: Readonly<Record<EagerIteratorHelper, Helper>> = {
  every: search(false, answers(false), answers(true)),
  find: search(true, (_b, _instr, value) => (r) => [carried(value, r)], undefinedAnswer),
  forEach,
  reduce,
  some: search(true, answers(true), answers(false)),
  toArray,
};
