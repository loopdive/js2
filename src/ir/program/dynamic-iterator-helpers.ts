// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) The iterator helpers that consume their iterator before they answer (§27.1.4: `every`, `find`, `forEach`,
 * `reduce`, `some`, `toArray`) and (#9039) `includes` and `join` of the proposals of those names, in the dynamic-value legalization, over the iterator protocol
 * (`dynamic-iterator-protocol.ts`), on what every helper starts with (`dynamic-iterator-helper-calls.ts`).
 */
import type { EagerIteratorHelper } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { emptyArray } from "./dynamic-array-like.js";
import { createIndex } from "./dynamic-index-operations.js";
import { readSlot, VALUE, writeSlot } from "./dynamic-index-loop.js";
import { sameValueZero } from "./dynamic-array-index-of.js";
import { joinElement, separatorText } from "./dynamic-array-join.js";
import { integralNumber, naturalOrInfinite } from "./dynamic-iterator-counts.js";
import { afterChecks, direct, overCallback, type Helper, type HelperCall } from "./dynamic-iterator-helper-calls.js";
import {
  closeIterator,
  closingOnThrow,
  forEachIteratorValue,
  type IteratorRecord,
} from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, passedArgument, typeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { emptyText, startText } from "./slot-instrs.js";

const FLAG = { kind: "i32" } as const;

/** What a search answers: of the value found, and where there is none. */
interface SearchAnswer {
  readonly found: (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId) => Arm;
  readonly missed: (b: ObjectStaticBuilders, instr: IrInstr) => Arm;
}

/** The first value of `record` that `matches`, by the Boolean it defines, closes the iterator and is `found`. */
const firstMatch =
  (
    b: ObjectStaticBuilders,
    { instr, what }: HelperCall,
    record: IteratorRecord,
    matches: (value: IrValueId, count: IrValueId, matched: IrValueId) => IrInstr[],
    { found, missed }: SearchAnswer,
  ): Arm =>
  (r) => {
    const answered = b.slot(`${what} answer`, VALUE);
    const [absent, matched] = [b.fresh(), b.fresh()];
    const step = (value: IrValueId, count: IrValueId): IrInstr[] => {
      const picked = b.fresh();
      return [
        ...matches(value, count, matched),
        statementIf(matched, [...found(b, instr, value)(picked), writeSlot(answered, picked)]),
      ];
    };
    return [
      ...missed(b, instr)(absent),
      writeSlot(answered, absent),
      ...forEachIteratorValue(b, instr, what, record, step, matched),
      readSlot(answered, r, CARRIER),
    ];
  };

/** `every`, `find` and `some`: the {@link firstMatch} is that whose callback's answer is `stopsOn` under ToBoolean. */
const search = (stopsOn: boolean, answer: SearchAnswer): Helper =>
  overCallback((b, call, visit) => (record) => {
    const matches = (value: IrValueId, count: IrValueId, matched: IrValueId): IrInstr[] => {
      const [answered, truth] = [b.fresh(), b.fresh()];
      const toBoolean = (result: IrValueId) => b.intrinsic(call.instr, "js.value.to_boolean", [answered], result);
      return [
        ...visit(value, count, answered),
        ...(stopsOn
          ? [toBoolean(matched)]
          : [
              toBoolean(truth),
              { kind: "unary", op: "i32.eqz", rand: truth, result: matched, resultType: BOOLEAN } as const,
            ]),
      ];
    };
    return firstMatch(b, call, record, matches, answer);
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

const WHETHER_FOUND: SearchAnswer = { found: answers(true), missed: answers(false) };

/** `includes`: a value SameValueZero to the argument, after the first `skippedElements`, which are not converted. */
const includes: Helper = (b, call) => (r) => {
  const { instr, args } = call;
  const search = operand(b, instr, args[0]);
  const [skipped, toSkip] = [b.fresh(), b.fresh()];
  const none: Arm = (s) => {
    const zero = b.fresh();
    return [numberConst(0, zero), b.intrinsic(instr, "js.number.box", [zero], s)];
  };
  const given =
    (value: IrValueId): Arm =>
    (s) => [carried(value, s)];
  const matches = (value: IrValueId, count: IrValueId, matched: IrValueId): IrInstr[] => {
    const [same, reached] = [b.fresh(), b.fresh()];
    return [
      ...sameValueZero(b, instr, value, search.value, same),
      booleanOf("f64.le", toSkip, count, reached),
      booleanOf("i32.and", same, reached, matched),
    ];
  };
  const name = "skippedElements";
  return [
    ...search.instrs,
    ...unlessUndefined(b, instr, args[1], { absent: none, present: given }, skipped, CARRIER),
    ...afterChecks(
      b,
      call,
      [...integralNumber(b, call, skipped, toSkip, name, false), naturalOrInfinite(b, toSkip, name)],
      direct(b, call, (record) => firstMatch(b, call, record, matches, WHETHER_FOUND)),
    )(r),
  ];
};

/** `join`: the separator is converted before `next` is read; what a conversion throws closes the iterator. */
const join: Helper = (b, call) => (r) => {
  const { instr, what, iterator, args } = call;
  const [separators, output] = [b.slot(`${what} separator`, VALUE), b.slot(`${what} output`, VALUE)];
  const [converted, held, separator, zero] = Array.from({ length: 4 }, b.fresh);
  return [
    closingOnThrow(b, what, closeIterator(b, instr, what, iterator, "throw"), [
      ...separatorText(b, instr, args[0], converted),
      ...startText(b, separators, converted),
    ]),
    readSlot(separators, held, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [held], separator),
    numberConst(0, zero),
    ...emptyText(b, output),
    ...direct(b, call, (record) => (s) => [
      ...forEachIteratorValue(b, instr, what, record, (value, index) =>
        joinElement(b, instr, { output, separator, index, zero }, value, []),
      ),
      readSlot(output, s, CARRIER),
    ])(r),
  ];
};

const forEach = overCallback((b, { instr, what }, visit) => (record) => (r) => [
  ...forEachIteratorValue(b, instr, what, record, (value, count) => visit(value, count, b.fresh())),
  ...undefinedAnswer(b, instr)(r),
]);

/** The accumulator starts as the initial value where the call passes one, else as the first value: none is the TypeError. */
const reduce = overCallback((b, call, visit) => (record) => (r) => {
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
    ...forEachIteratorValue(b, call.instr, call.what, record, (value, count) => [createIndex(r, count, value)]),
  ]);

/** The eager helpers of %IteratorPrototype%. */
export const EAGER_HELPERS: Readonly<Record<EagerIteratorHelper, Helper>> = {
  every: search(false, { found: answers(false), missed: answers(true) }),
  find: search(true, { found: (_b, _instr, value) => (r) => [carried(value, r)], missed: undefinedAnswer }),
  forEach,
  includes,
  join,
  reduce,
  some: search(true, WHETHER_FOUND),
  toArray,
};
