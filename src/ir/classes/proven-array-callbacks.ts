// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9848, #9944) The methods of a proven array that call a function of the program for its elements. The array keeps its
 * length or gets longer while they run, and has no holes, which they would pass over (`proven-arrays.ts`).
 */
import type { ts } from "../../ts-api.js";
import type { VisitingMethod } from "../analysis/object-flow/array-methods.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { irBool } from "../numeric/boolean-brand.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { provenArray, when } from "./proven-array-forms.js";
import { provenElements } from "./proven-array-iteration.js";
import { number } from "./proven-array-keys.js";
import { arrayToFill, type FilledArray } from "./proven-array-making.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { F64, I32, type SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

/** One call while it is lowered. Its arguments are evaluated. */
interface Visit {
  readonly builder: IrFunctionBuilder;
  /** The length that the array has when the method starts. */
  readonly count: IrValueId;
  /** What the call gives besides the function. */
  readonly initial: IrValueId | undefined;
  at(index: IrValueId): IrValueId;
  /** What the function answers for an element, behind the values in `before`. */
  answer(element: IrValueId, index: IrValueId, ...before: readonly IrValueId[]): IrValueId;
  /** The array that the method makes. */
  make(length: IrValueId): FilledArray;
}

const VISITS: Readonly<Record<VisitingMethod, (visit: Visit) => IrValueId>> = {
  forEach({ builder, count, at, answer }) {
    indexLoop(builder, count, (index) => void answer(at(index), index));
    return builder.emitDynUndefined();
  },
  map({ builder, count, at, answer, make }) {
    const made = make(count);
    indexLoop(builder, count, (index) => made.store(index, answer(at(index), index)));
    return made.value;
  },
  filter(visit) {
    const { builder, count, at, make } = visit;
    const made = make(number(builder, 0));
    const chosen = slot(builder, "__chosen", number(builder, 0));
    indexLoop(builder, count, (index) => {
      const element = at(index);
      when(builder, isTrue(visit, element, index), () => {
        const place = chosen.read();
        made.store(place, element);
        chosen.write(builder.emitBinary("f64.add", place, number(builder, 1), F64));
      });
    });
    return made.value;
  },
  reduce({ builder, count, initial, at, answer }) {
    if (initial === undefined) {
      const isEmpty = builder.emitBinary("f64.eq", count, number(builder, 0), I32);
      emitThrowTypeErrorIf(builder, isEmpty, "Reduce of empty array with no initial value", REALM_TYPE_ERROR);
    }
    const total = dynamicSlot(builder, "__reduced", initial ?? at(number(builder, 0)));
    const step = (index: IrValueId) => total.write(answer(at(index), index, total.read()));
    indexLoop(builder, count, step, number(builder, initial === undefined ? 1 : 0));
    return total.read();
  },
  find(visit) {
    const { builder } = visit;
    const found = dynamicSlot(builder, "__found", builder.emitDynUndefined());
    search(visit, true, (_, element) => found.write(element));
    return found.read();
  },
  findIndex: (visit) => placeOf(visit, true),
  some: (visit) => visit.builder.emitBinary("f64.ge", placeOf(visit, true), number(visit.builder, 0), irBool()),
  every: (visit) => visit.builder.emitBinary("f64.lt", placeOf(visit, false), number(visit.builder, 0), irBool()),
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
  const [callback, initial] = call.arguments.map((argument) => source.value(argument));
  const { length, at } = provenElements(builder, provenArray(builder, receiver, known, shapes));
  return VISITS[method]({
    builder,
    count: length(),
    initial,
    at,
    answer(element, index, ...before) {
      const given = [...before, element, index, receiver].slice(0, known.read);
      return source.callFunction(
        callback!,
        given.map((value) => boxed(builder, value)),
      );
    },
    make: (size) => arrayToFill(builder, known.made, shapes, size),
  });
}

const isTrue = ({ builder, answer }: Visit, element: IrValueId, index: IrValueId): IrValueId =>
  builder.emitDynTruthy(answer(element, index));

/** Runs `found` for the first element for which the function answers `wanted`, and asks for no other after it. */
function search(visit: Visit, wanted: boolean, found: (index: IrValueId, element: IrValueId) => void): void {
  const { builder, count, at } = visit;
  indexLoop(builder, count, (index, leave) => {
    const element = at(index);
    const answer = isTrue(visit, element, index);
    when(builder, wanted ? answer : builder.emitUnary("i32.eqz", answer, I32), () => {
      found(index, element);
      leave();
    });
  });
}

/** The index of that element, or -1. */
function placeOf(visit: Visit, wanted: boolean): IrValueId {
  const { builder } = visit;
  const place = slot(builder, "__place", number(builder, -1));
  search(visit, wanted, place.write);
  return place.read();
}

interface Variable {
  read(): IrValueId;
  write(value: IrValueId): void;
}

/** A variable of the loop, for a number. */
function slot(builder: IrFunctionBuilder, name: string, start: IrValueId): Variable {
  const index = builder.declareSlot(name, { kind: "f64" });
  const write = (value: IrValueId) => builder.emitSlotWrite(index, value);
  write(start);
  return { read: () => builder.emitSlotRead(index), write };
}

/** One for any value. */
function dynamicSlot(builder: IrFunctionBuilder, name: string, start: IrValueId): Variable {
  const index = builder.declareSlot(name, { kind: "externref" });
  const write = (value: IrValueId) =>
    builder.emitSlotWrite(index, builder.emitCoerceToExternref(boxed(builder, value)));
  write(start);
  return { read: () => builder.emitSlotReadAs(index, irDynamic()), write };
}
