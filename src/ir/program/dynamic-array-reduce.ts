// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { visitor, withCallback, type Visitor } from "./dynamic-array-callback.js";
import { getIndex, type ElementsOf } from "./dynamic-array-like.js";
import {
  descending,
  indexLoop,
  indexSearch,
  passedArgument,
  readSlot,
  successor,
  UP,
  writeSlot,
  type Direction,
} from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, statementIf } from "./dynamic-value-types.js";

const ACCUMULATOR = { kind: "externref" } as const;
const INDEX = { kind: "f64" } as const;

/**
 * Array.prototype.reduce (§23.1.3.24) counting `UP`, reduceRight (§23.1.3.25) counting down, over `elementsOf`: the
 * accumulator starts as the initial value where the call passes one (by the argument count: an explicit `undefined`
 * is one), else as the first present element, whose absence is the TypeError; then each later present element's
 * callback, called with `this` undefined and the accumulator first, answers the next one.
 */
export const arrayReduce = (direction: Direction, elementsOf: ElementsOf) => {
  const method = direction === UP ? "reduce" : "reduceRight";
  return withCallback(method, elementsOf, (b, call, object, callback, length) => (r) => {
    const v = visitor(b, call.instr, object, callback, undefined);
    const accumulator = b.slot(`${method} accumulator`, ACCUMULATOR);
    const next = b.slot(`${method} next index`, INDEX);
    const range = direction === UP ? { instrs: [], first: v.zero, end: length } : descending(b, length);
    const seeded = b.fresh();
    const reduced = (s: IrValueId): IrInstr[] => {
      const start = b.fresh();
      return [
        readSlot(next, start),
        ...indexLoop(
          b,
          `${method} index`,
          start,
          range.end,
          (index) => {
            const [key, has, value, previous, answer] = Array.from({ length: 5 }, b.fresh);
            return [
              ...v.present(index, key, has),
              statementIf(has, [
                readSlot(accumulator, previous, CARRIER),
                ...v.call(index, key, value, answer, previous),
                writeSlot(accumulator, answer),
              ]),
            ];
          },
          direction,
        ),
        readSlot(accumulator, s, CARRIER),
      ];
    };
    return [
      ...v.start,
      ...range.instrs,
      ...seed(b, call, { method, v, accumulator, next, direction, ...range }, seeded),
      b.branch(
        seeded,
        reduced,
        (s) => typeErrorAnswer(b, call.instr, "Reduce of empty array with no initial value", s),
        r,
        CARRIER,
      ),
    ];
  });
};

/** A reduction's visits, its slots (`accumulator`, the `next` index) and its bounds. */
interface Seeding {
  readonly method: string;
  readonly v: Visitor;
  readonly accumulator: number;
  readonly next: number;
  readonly direction: Direction;
  readonly first: IrValueId;
  readonly end: IrValueId;
}

/**
 * The accumulator's first value and the index after it, into their slots, and whether there is one into `seeded`: the
 * initial value, else the first present element.
 */
function seed(b: ObjectStaticBuilders, call: BuiltinCall, s: Seeding, seeded: IrValueId): IrInstr[] {
  const passed = b.fresh();
  const initial = passedArgument(b, call, 1, passed);
  const fromInitial = (r: IrValueId): IrInstr[] => [
    writeSlot(s.accumulator, initial.value),
    writeSlot(s.next, s.first),
    booleanConst(true, r),
  ];
  const fromElements = (r: IrValueId): IrInstr[] => {
    const [stopped, found] = [b.fresh(), b.fresh()];
    const present = (index: IrValueId, has: IrValueId) => s.v.present(index, b.fresh(), has);
    const take = (t: IrValueId): IrInstr[] => {
      const [value, after] = [b.fresh(), b.fresh()];
      return [
        ...getIndex(b, s.v.object, stopped, value),
        writeSlot(s.accumulator, value),
        ...successor(b, stopped, after, s.direction),
        writeSlot(s.next, after),
        booleanConst(true, t),
      ];
    };
    return [
      ...indexSearch(b, `${s.method} seed index`, s.first, s.end, present, stopped, s.direction),
      { kind: "binary", op: s.direction.within, lhs: stopped, rhs: s.end, result: found, resultType: BOOLEAN },
      b.branch(found, take, (t) => [booleanConst(false, t)], r, BOOLEAN),
    ];
  };
  return [...initial.instrs, b.branch(passed, fromInitial, fromElements, seeded, BOOLEAN)];
}
