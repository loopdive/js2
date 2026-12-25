// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9039) `chunks` and `windows` of %IteratorPrototype% (the iterator chunking proposal) in the dynamic-value
 * legalization: a helper object (`dynamic-iterator-helper-object.ts`) whose source is the argument vector « iterator,
 * next, buffer, size », for `windows` with `undersized` too, and whose count is that of the values the buffer holds. The
 * buffer is a realm array no program reaches: what is yielded is a copy.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { appendAt, emptyArray } from "./dynamic-array-like.js";
import { indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { createIndex, getIndex } from "./dynamic-index-operations.js";
import { arraySize, integralNumber } from "./dynamic-iterator-counts.js";
import {
  afterChecks,
  direct,
  type ArgumentCheck,
  type Helper,
  type HelperCall,
} from "./dynamic-iterator-helper-calls.js";
import { overRecord, stepBelow, withValue, type HelperStep } from "./dynamic-iterator-helper-object.js";
import { recordIn } from "./dynamic-iterator-pair.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, operand, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { booleanConst, booleanOf, carried, difference, numberConst, statementIf } from "./dynamic-value-types.js";

/** The helper `name` of the first argument, `sizeName`, after which `checks` holds; its source ends with `held`. */
function overSize(
  b: ObjectStaticBuilders,
  call: HelperCall,
  name: "chunks" | "windows",
  sizeName: string,
  checks: readonly ArgumentCheck[] = [],
  held: readonly IrValueId[] = [],
): Arm {
  const { instr, args } = call;
  const given = operand(b, instr, args[0]);
  const [size, buffer] = [b.fresh(), b.fresh()];
  const sizeChecks = [...integralNumber(b, instr, given.value, size, sizeName, true), arraySize(b, size, sizeName)];
  const make = direct(b, call, (record) => (r) => [
    ...emptyArray(b, buffer),
    ...overRecord(b, instr, name, record, [buffer, given.value, ...held])(r),
  ]);
  return (r) => [...given.instrs, ...afterChecks(b, call, [...sizeChecks, ...checks], make)(r)];
}

export const chunks: Helper = (b, call) => overSize(b, call, "chunks", "chunkSize");

/** Whether `value` is the string `text`. */
function isText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, text: string, result: IrValueId): IrInstr[] {
  const [native, boxed] = [b.fresh(), b.fresh()];
  return [
    b.text(text, native),
    carried(native, boxed),
    b.intrinsic(instr, "js.value.strict_eq", [value, boxed], result),
  ];
}
const ALLOW_PARTIAL = "allow-partial";

/** `windows`: `undersized` is "only-full", as where it is `undefined`, or "allow-partial", else the TypeError. */
export const windows: Helper = (b, call) => (r) => {
  const { instr, args } = call;
  const undersized = operand(b, instr, args[1]);
  const [absent, full, partial, defaults, cond] = Array.from({ length: 5 }, b.fresh);
  const isKnown: ArgumentCheck = {
    instrs: [
      ...b.anyKind(instr, ["undefined"], undersized.value, absent),
      ...isText(b, instr, undersized.value, "only-full", full),
      ...isText(b, instr, undersized.value, ALLOW_PARTIAL, partial),
      booleanOf("i32.or", absent, full, defaults),
      booleanOf("i32.or", defaults, partial, cond),
    ],
    cond,
    error: typeErrorAnswer,
    message: 'undersized is neither "only-full" nor "allow-partial"',
  };
  return [...undersized.instrs, ...overSize(b, call, "windows", "windowSize", [isKnown], [undersized.value])(r)];
};

/** `to`[i - `start`] = `from`[i] for each index i from `start` on, below `end`. */
function copyDown(
  b: ObjectStaticBuilders,
  name: string,
  from: IrValueId,
  start: number,
  end: IrValueId,
  to: IrValueId,
): IrInstr[] {
  const first = b.fresh();
  return [
    numberConst(start, first),
    ...indexLoop(b, name, first, end, (index) => {
      const [value, target] = [b.fresh(), b.fresh()];
      return [...getIndex(b, from, index, value), difference(index, first, target), createIndex(to, target, value)];
    }),
  ];
}

/** How a helper goes on over its buffer. */
interface Buffering {
  /** Room in the full `buffer` for the next value. */
  readonly makeRoom: (step: HelperStep, buffer: IrValueId, size: IrValueId) => IrInstr[];
  /** Whether it yields a buffer that is neither empty nor full once the iterator below is done. */
  readonly yieldsRest: (step: HelperStep, source: IrValueId, result: IrValueId) => IrInstr[];
}

/** The next `size` values of the iterator below, or what is left of them. */
const pullBuffer =
  ({ makeRoom, yieldsRest }: Buffering) =>
  (step: HelperStep, source: IrValueId): IrInstr[] => {
    const { b, instr, what, count, settle, settleLast, finish } = step;
    const { instrs, record } = recordIn(b, source);
    const [buffer, boxed] = [argumentOf(b, source, 2), argumentOf(b, source, 3)];
    const size = b.fresh();
    const copy = (length: IrValueId, yields: (list: IrValueId) => IrInstr[]): IrInstr[] => {
      const list = b.fresh();
      return [...emptyArray(b, list), ...copyDown(b, `${what} copied`, buffer.value, 0, length, list), ...yields(list)];
    };
    const whereFull = (then: IrInstr[]): IrInstr[] => {
      const [held, full] = [b.fresh(), b.fresh()];
      return [readSlot(count, held), booleanOf("f64.eq", held, size, full), statementIf(full, then)];
    };
    const take = (value: IrValueId): IrInstr[] => [
      ...whereFull(makeRoom(step, buffer.value, size)),
      ...appendAt(b, count, buffer.value, value),
      ...whereFull(copy(size, settle)),
    ];
    const rest = (): IrInstr[] => {
      const [held, zero, some, fewer, partial, allowed, yielded] = Array.from({ length: 7 }, b.fresh);
      return [
        readSlot(count, held),
        numberConst(0, zero),
        booleanOf("f64.lt", zero, held, some),
        booleanOf("f64.lt", held, size, fewer),
        booleanOf("i32.and", some, fewer, partial),
        ...yieldsRest(step, source, allowed),
        booleanOf("i32.and", partial, allowed, yielded),
        statementIf(yielded, copy(held, settleLast), finish()),
      ];
    };
    return [
      ...instrs,
      ...buffer.instrs,
      ...boxed.instrs,
      b.intrinsic(instr, "js.number.unbox", [boxed.value], size),
      ...stepBelow(step, record, (answer) => withValue(b, answer, take), rest()),
    ];
  };

/** A chunk starts over. */
export const pullChunk = pullBuffer({
  makeRoom: ({ b, count }) => {
    const none = b.fresh();
    return [numberConst(0, none), writeSlot(count, none)];
  },
  yieldsRest: (_step, _source, result) => [booleanConst(true, result)],
});

/** A window moves on by one value. */
export const pullWindow = pullBuffer({
  makeRoom: ({ b, what, count }, buffer, size) => {
    const [one, remaining] = [b.fresh(), b.fresh()];
    return [
      ...copyDown(b, `${what} moved`, buffer, 1, size, buffer),
      numberConst(1, one),
      difference(size, one, remaining),
      writeSlot(count, remaining),
    ];
  },
  yieldsRest: ({ b, instr }, source, result) => {
    const undersized = argumentOf(b, source, 4);
    return [...undersized.instrs, ...isText(b, instr, undersized.value, ALLOW_PARTIAL, result)];
  },
});
