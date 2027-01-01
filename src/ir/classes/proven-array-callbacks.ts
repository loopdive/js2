// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9848, #9944) The methods of a proven array that call a function of the program for its elements. The array keeps its
 * length or gets longer while they run, and has no holes, which they would pass over (`proven-arrays.ts`).
 *
 * `arrays/vector-method-lowering.ts` has the same methods for number vectors. Little of it fits: no callback changes such
 * a vector, so it copies the vector first, puts the body of the callback in place of the call and works on f64.
 */
import type { ts } from "../../ts-api.js";
import type { VisitingMethod } from "../analysis/object-flow/array-methods.js";
import { indexLoop } from "../arrays/place-loops.js";
import { throwIfNothingToReduce } from "../arrays/vector-method-lowering.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import type { InPlaceFunction } from "../functions/in-place-callback.js";
import { newSlot, type Slot } from "../lowering/slots.js";
import { irBool } from "../numeric/boolean-brand.js";
import { when } from "./proven-array-forms.js";
import { provenArray } from "./proven-array-views.js";
import { provenElements } from "./proven-array-iteration.js";
import { number } from "./proven-array-keys.js";
import { arrayToFill, type FilledArray } from "./proven-array-making.js";
import { isPlace, noPlace, slotOf } from "./proven-array-slots.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { F64, I32, type SealedShapes } from "./sealed-shapes.js";
import { answerStorage } from "./sealed-locals.js";
import { boxed } from "./sealed-values.js";

/** One call while it is lowered. Its arguments are evaluated. */
interface Visit {
  readonly builder: IrFunctionBuilder;
  /** The length that the array has when the method starts. */
  readonly count: IrValueId;
  /** What the call gives besides the function. */
  readonly initial: IrValueId | undefined;
  at(index: IrValueId): IrValueId;
  /** A slot for what the call answers, and for what becomes that. */
  answers(name: string, start?: IrValueId): Slot;
  /** What the function answers to `given`, behind which it gets the array. */
  answer(...given: readonly IrValueId[]): IrValueId;
  /** The truth of that, as an i32. */
  isTrue(...given: readonly IrValueId[]): IrValueId;
  /** Calls it for nothing but what it does. */
  run(...given: readonly IrValueId[]): void;
  /** The array that the method makes. */
  make(length: IrValueId): FilledArray;
}

const VISITS: Readonly<Record<VisitingMethod, (visit: Visit) => IrValueId>> = {
  forEach({ builder, count, at, run }) {
    indexLoop(builder, count, (index) => run(at(index), index));
    return builder.emitDynUndefined();
  },
  map({ builder, count, at, answer, make }) {
    const made = make(count);
    indexLoop(builder, count, (index) => made.store(index, answer(at(index), index)));
    return made.value;
  },
  filter({ builder, count, at, isTrue, make }) {
    const made = make(number(builder, 0));
    const chosen = newSlot(builder, "__chosen", "f64", number(builder, 0));
    indexLoop(builder, count, (index) => {
      const element = at(index);
      when(builder, isTrue(element, index), () => {
        const place = chosen.read();
        made.store(place, element);
        chosen.write(builder.emitBinary("f64.add", place, number(builder, 1), F64));
      });
    });
    return made.value;
  },
  reduce({ builder, count, initial, at, answer, answers }) {
    if (initial === undefined)
      throwIfNothingToReduce(builder, builder.emitBinary("f64.eq", count, number(builder, 0), I32));
    const total = answers("__reduced", initial ?? at(number(builder, 0)));
    const step = (index: IrValueId) => total.write(answer(total.read(), at(index), index));
    indexLoop(builder, count, step, number(builder, initial === undefined ? 1 : 0));
    return total.read();
  },
  find(visit) {
    const { builder } = visit;
    const found = visit.answers("__found");
    search(visit, true, (_, element) => found.write(element));
    return found.read();
  },
  findIndex: (visit) => placeOf(visit, true),
  some: (visit) => isPlace(visit.builder, placeOf(visit, true)),
  every: (visit) => visit.builder.emitUnary("i32.eqz", isPlace(visit.builder, placeOf(visit, false)), irBool()),
};

/** The call of such a method. */
export function visitArray(
  call: ts.CallExpression,
  method: VisitingMethod,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  source: SealedCallSource,
): IrValueId {
  const [callback] = call.arguments;
  const run = functionGiven(builder, callback!, source);
  const initial = call.arguments[1] && source.value(call.arguments[1]);
  const { length, at } = provenElements(builder, provenArray(builder, receiver, known, shapes));
  const read = (given: readonly IrValueId[]) =>
    [...given, receiver].slice(0, known.read).map((value) => boxed(builder, value));
  const storage = answerStorage(call, known, shapes);
  const answers = (name: string, start?: IrValueId) => slotOf(builder, name, storage, start);
  return VISITS[method]({
    builder,
    count: length(),
    initial,
    at,
    answers,
    answer: (...given) => run(read(given), () => answers("__answer"))!,
    isTrue: (...given) => run(read(given), "truth")!,
    run: (...given) => void run(read(given), "nothing"),
    make: (size) => arrayToFill(builder, known.made, shapes, size),
  });
}

/** The function that the call hands over, in place of its call where that can be. */
export const functionGiven = (
  builder: IrFunctionBuilder,
  callback: ts.Expression,
  source: SealedCallSource,
): InPlaceFunction => source.inPlace(callback) ?? called(builder, source.value(callback), source);

/** The same for a function that is not put in place of its call. */
const called =
  (builder: IrFunctionBuilder, callback: IrValueId, { callFunction }: SealedCallSource): InPlaceFunction =>
  (given, returns) => {
    const answer = callFunction(callback, given);
    return returns === "truth" ? builder.emitDynTruthy(answer) : answer;
  };

/** The first element for which the function answers `wanted`. It is asked for no other after that one. */
const search = (visit: Visit, wanted: boolean, found: (index: IrValueId, element: IrValueId) => void): void =>
  indexLoop(visit.builder, visit.count, (index, leave) => {
    const { builder } = visit;
    const element = visit.at(index);
    const answer = visit.isTrue(element, index);
    when(builder, wanted ? answer : builder.emitUnary("i32.eqz", answer, I32), () => {
      found(index, element);
      leave();
    });
  });

/** The index of that element, or -1. */
function placeOf(visit: Visit, wanted: boolean): IrValueId {
  const place = noPlace(visit.builder);
  search(visit, wanted, place.write);
  return place.read();
}
