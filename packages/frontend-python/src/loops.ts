// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Loops over the values of a range, a list, a text or an iterator. */
import type { IrLabelId, IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { askAny, hasAny } from "./any.js";
import type { PythonBody, PythonValue } from "./body.js";
import { elementAt, withinLength } from "./containers.js";
import { derived } from "./derived.js";
import { dictIterator } from "./dictionaries.js";
import { dequeIterator } from "./deques.js";
import { refuse } from "./diagnostics.js";
import { type Bound, meet } from "./known.js";
import { advance, current, elementOf, isIteratorValue } from "./iterators.js";
import { elementsIn, isLongTupleValue } from "./long-tuples.js";
import { floatConstant, intConstant, MAX_INT, rangeOf } from "./numbers.js";
import { listOfTuple } from "./literals.js";
import { boxed } from "./objects/conversions.js";
import { typedOr } from "./objects/fallback.js";
import { iterator, next } from "./objects/operations.js";
import { i32 } from "./objects/runtime.js";
import { required } from "./operands.js";
import { setIterator } from "./sets.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { isTupleValue } from "./tuples.js";
import { F64, I32, irTypeOf, OBJECT } from "./types.js";

/** Emits the code for one value, which gets the reference if that is an object, and that behind the last one. */
interface Iteration {
  visit(value: PythonValue): void;
  otherwise: (() => void) | undefined;
}

/** Emit a loop that runs what `visit` emits for each value of `iterable`. */
export function forEach(
  body: PythonBody,
  iterable: Expression,
  visit: Iteration["visit"],
  otherwise?: () => void,
): void {
  const iteration = { visit, otherwise };
  const range = callOf(body, iterable, "range");
  const [turned] = callOf(body, iterable, "reversed")?.args ?? [];
  const falling = turned && callOf(body, turned, "range");
  if (range || (falling && falling.args.length < 3)) forRange(body, (range ?? falling)!, !range, iteration);
  else {
    const asWritten =
      iterable.kind === "set" ? derived(iterable, (set) => ({ ...set, isIterated: true })) : iterated(iterable);
    forValues(
      body,
      body.ownership.within(() => body.value(asWritten)),
      iterable,
      iteration,
    );
  }
}

/** What stands for `iterable` where only its values matter: those of a tuple can be of several types, as in a list. */
export const iterated = (iterable: Expression): Expression =>
  iterable.kind === "tuple" ? derived(iterable, (tuple): Expression => ({ ...tuple, kind: "list" })) : iterable;

/** `value` as something with places or an iterator, if it can give values one after the other. */
export function iterableOf(body: PythonBody, given: PythonValue, at: Node): PythonValue {
  const value = required(body, given, "_none_not_iterable");
  if (hasAny(value)) return askAny(body, "_iterate", [value], at);
  if (isTupleValue(value)) return listOfTuple(body, value, at);
  if (isLongTupleValue(value)) return elementsIn(value);
  return dictIterator(body, value, at) ?? setIterator(body, value, at) ?? dequeIterator(body, value, at) ?? value;
}

function forValues(body: PythonBody, given: PythonValue, at: Node, iteration: Iteration): void {
  if (given.type === OBJECT) {
    forObject(body, given, at, iteration);
    return;
  }
  const values = typedOr(
    body,
    at,
    () => {
      const found = iterableOf(body, given, at);
      return elementOf(found.type) ? found : refuse(`a loop over ${found.type} is not supported`, at);
    },
    () => body.ownership.within(() => boxed(body, given, at)),
  );
  if (values.type === OBJECT) {
    forObject(body, values, at, iteration);
    return;
  }
  // What an element is needed as, its container has to hold.
  const visit = (value: PythonValue): void => iteration.visit({ ...value, source: given.source });
  if (isIteratorValue(values)) {
    whileLoop(
      body,
      body.bound,
      () => advance(body, values).id,
      () => visit(current(body, values)),
      iteration.otherwise,
    );
    return;
  }
  const { builder } = body;
  counted(
    body,
    { ...iteration, visit },
    {
      kind: "i32",
      start: builder.emitConst({ kind: "i32", value: 0 }, I32),
      goesOn: (place) => withinLength(body, values, place),
      next: (place) => builder.emitBinary("i32.add", place, builder.emitConst({ kind: "i32", value: 1 }, I32), I32),
      value: (place) => elementAt(body, values, place),
    },
  );
}

/** A loop over what only CPython knows how to iterate. The caller has a reference to `iterable`, which goes to the loop. */
function forObject(body: PythonBody, iterable: PythonValue, at: Node, { visit, otherwise }: Iteration): void {
  const { builder, ownership } = body;
  const { line, column } = at.position;
  const iterating = ownership.slotOf(`for@${line}:${column}`, OBJECT);
  ownership.within(() => ownership.write(iterating, iterator(body, ownership.own(iterable.id))));
  const found = builder.declareSlot("for$next", { kind: "i32" });
  whileLoop(
    body,
    body.bound,
    () => {
      const element = next(body, builder.emitSlotReadAs(iterating, I32));
      builder.emitSlotWrite(found, element);
      return builder.emitBinary("i32.ne", element, i32(body, 0), irTypeOf("bool"));
    },
    () => visit(ownership.own(builder.emitSlotReadAs(found, I32))),
    // The iterator can also have ended with an error.
    otherwise &&
      (() => {
        body.runtime!.requireSuccess(body);
        otherwise();
      }),
  );
  body.runtime!.requireSuccess(body);
  ownership.clear(iterating);
}

/** Only exhaustion reaches else. Jumps within else belong to the enclosing loop. */
function loop(
  body: PythonBody,
  after: Bound,
  otherwise: (() => void) | undefined,
  emit: (label: IrLabelId) => void,
): void {
  const { builder } = body;
  const continueLabel = builder.freshLoopLabel();
  const breakLabel = otherwise && after ? builder.freshLoopLabel() : continueLabel;
  const breaks: Bound[] = [];
  const write = (): void => {
    body.loops.push({ continueLabel, breakLabel, breaks });
    emit(continueLabel);
    body.loops.pop();
    body.bound = after;
    if (after) otherwise?.();
  };
  if (breakLabel === continueLabel) write();
  else builder.emitLabeledBlock({ label: breakLabel, body: builder.collectBodyInstrs(write) });
  body.bound = breaks.reduce(meet, body.bound);
}

/** `after`: what is known where the condition ends the loop; undefined if only a `break` does. */
export function whileLoop(
  body: PythonBody,
  after: Bound,
  condition: () => IrValueId,
  lower: () => void,
  otherwise?: () => void,
): void {
  const { builder } = body;
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = body.ownership.within(condition);
  });
  loop(body, after, otherwise, (loopLabel) =>
    builder.emitWhileLoop({ cond, condValue, body: builder.collectBodyInstrs(lower), loopLabel }),
  );
}

/** How a `for` counts, in a variable of its own that the loop's body cannot reach. */
interface Counting {
  readonly kind: "i32" | "f64";
  readonly start: IrValueId;
  goesOn(count: IrValueId): IrValueId;
  next(count: IrValueId): IrValueId;
  value(count: IrValueId): PythonValue;
}

function counted(body: PythonBody, { visit, otherwise }: Iteration, counting: Counting): void {
  const { builder } = body;
  const slot = builder.declareSlot(`$count`, { kind: counting.kind });
  builder.emitSlotWrite(slot, counting.start);
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = counting.goesOn(builder.emitSlotRead(slot));
  });
  loop(body, body.bound, otherwise, (loopLabel) => {
    const code = builder.collectBodyInstrs(() => visit(counting.value(builder.emitSlotRead(slot))));
    const update = builder.collectBodyInstrs(() =>
      builder.emitSlotWrite(slot, counting.next(builder.emitSlotRead(slot))),
    );
    builder.emitForLoop({ cond, condValue, body: code, update, loopLabel });
  });
}

/** `expression`, if it calls Python's own function `name`. */
export const callOf = (body: PythonBody, expression: Expression, name: string): ExpressionOf<"call"> | undefined =>
  expression.kind === "call" &&
  expression.callee.kind === "name" &&
  expression.callee.name === name &&
  !body.isOwnName(name)
    ? expression
    : undefined;

/** The start, the end and the step of `call`, a call of `range`. */
export function rangeArguments(
  body: PythonBody,
  call: ExpressionOf<"call">,
): readonly [PythonValue, PythonValue, PythonValue] {
  if (call.args.length < 1 || call.args.length > 3 || call.keywords.length)
    refuse("range takes one to three arguments", call);
  const args = call.args.map((arg) => body.valueAs(arg, "int", "an argument of range()"));
  const step = args[2] ?? intConstant(body, 1);
  const { min, max } = rangeOf(step);
  if (min <= 0 && max >= 0)
    body.failIf(
      body.builder.emitBinary("f64.eq", step.id, floatConstant(body, 0), irTypeOf("bool")),
      "_range_step_error",
    );
  return args.length === 1 ? [intConstant(body, 0), args[0]!, step] : [args[0]!, args[1]!, step];
}

function forRange(body: PythonBody, call: ExpressionOf<"call">, isReversed: boolean, iteration: Iteration): void {
  const { builder } = body;
  let [start, stop, step] = rangeArguments(body, call);
  if (isReversed) {
    // Without a check: one beyond the exact integers is still an exact number, and the loop does not give it.
    const before = (value: PythonValue): PythonValue => {
      const { min, max } = rangeOf(value);
      const id = builder.emitBinary("f64.sub", value.id, floatConstant(body, 1), F64);
      return { type: "int", id, range: { min: min - 1, max: max - 1 } };
    };
    [start, stop, step] = [before(stop), before(start), intConstant(body, -1)];
  }
  const [first, last, by] = [rangeOf(start), rangeOf(stop), rangeOf(step)];
  const [mayRise, mayFall] = [by.max > 0, by.min < 0];
  const zero = floatConstant(body, 0);
  const rises = (count: IrValueId): IrValueId => builder.emitBinary("f64.lt", count, stop.id, irTypeOf("bool"));
  const falls = (count: IrValueId): IrValueId => builder.emitBinary("f64.gt", count, stop.id, irTypeOf("bool"));
  const range = {
    min: Math.max(-MAX_INT, mayFall ? Math.min(first.min, last.min + 1) : first.min),
    max: Math.min(MAX_INT, mayRise ? Math.max(first.max, last.max - 1) : first.max),
  };
  counted(body, iteration, {
    kind: "f64",
    start: start.id,
    goesOn: (count) => {
      if (!mayFall) return rises(count);
      if (!mayRise) return falls(count);
      const up = builder.emitBinary("f64.gt", step.id, zero, irTypeOf("bool"));
      return body.choose(
        "bool",
        up,
        () => rises(count),
        () => falls(count),
      ).id;
    },
    // A sum beyond the exact integers is beyond `stop` too, however it is rounded.
    next: (count) => builder.emitBinary("f64.add", count, step.id, F64),
    value: (id) => ({ type: "int", id, range }),
  });
}
