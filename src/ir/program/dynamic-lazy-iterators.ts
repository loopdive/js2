// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8371) The iterators made over another iterator, in the dynamic-value legalization: the lazy helpers of
 * %IteratorPrototype% (§27.1.4: `map`, `filter`, `take`, `drop`, `flatMap`) with %IteratorHelperPrototype%'s `next` and
 * `return` (§27.1.2.1), and Iterator.from (§27.1.3.2.1) with %WrapForValidIteratorPrototype%'s.
 *
 * Both are realm iterator objects (`realm-iterator-bodies.ts`). A helper object's object slot holds its state, the
 * argument vector « iterator, next, callback, inner » ({@link stateOf}), `null` once it is completed and `undefined`
 * while it executes; its index slot the count of values its callback has seen, or `take`'s and `drop`'s remaining; its
 * kind the helper. `inner` is `undefined` until the first `next`, then flatMap's inner record « iterator, next » or
 * `null` between two. A wrapper's object slot holds the record « iterator, next ».
 */
import type { LazyIteratorKind, LazyIteratorMethod } from "../../runtime/contracts/iterator-objects.js";
import { lazyIteratorMethodId } from "../../runtime/contracts/native-realm-catalog.js";
import { LAZY_ITERATOR_HELPERS, type LazyIteratorHelper } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { ITERATOR_PROTOTYPE_ID, LAZY_ITERATOR_OBJECTS, REALM_BRAND } from "./builtin-prototype-keys.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { iteratorMethodOf, type Iterated } from "./dynamic-for-of.js";
import { iterResult } from "./dynamic-generators.js";
import { INDEX, VALUE, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { direct, visitor, withCallback, type Helper, type Visit } from "./dynamic-iterator-helper-calls.js";
import { createIteratorObject, exhausted } from "./dynamic-iterator-objects.js";
import {
  closeIterator,
  closingOnThrow,
  iteratorStep,
  protocolCall,
  selfIterator,
  type IteratorRecord,
  type RecordRead,
} from "./dynamic-iterator-protocol.js";
import { truncatedNumber } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentOf,
  getNamed,
  operand,
  rangeErrorAnswer,
  realmCall,
  typeErrorAnswer,
  vectorOf,
} from "./dynamic-realm-calls.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  booleanConst,
  booleanOf,
  carried,
  numberConst,
  statementIf,
} from "./dynamic-value-types.js";

const FLAG = { kind: "i32" } as const;
const nullConst = (result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "null", ty: CARRIER },
  result,
  resultType: CARRIER,
});
/** The object slot `state` and the index slot `count` of the helper object `receiver` written. */
const advance = (receiver: IrValueId, state: IrValueId, count: IrValueId): IrInstr =>
  realmCall("js.object.iterator-advance", [receiver, state, count]);

/** A new helper object of `name` over `record`: a callback's helper with `callback`, a limit's with `remaining`. */
function helperObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: LazyIteratorHelper,
  { iterator, next }: IteratorRecord,
  { callback, remaining }: { readonly callback?: IrValueId; readonly remaining?: IrValueId },
): Arm {
  return (r) => {
    const [unstarted, state] = [b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.undefined", [], unstarted),
      ...vectorOf(b, [iterator, next, callback ?? unstarted, unstarted], state),
      ...b.selectorCall(LAZY_ITERATOR_OBJECTS.helper.create, [state], LAZY_ITERATOR_HELPERS.indexOf(name), r),
      ...(remaining === undefined ? [] : [advance(r, state, remaining)]),
    ];
  };
}

const overCallback = (name: LazyIteratorHelper): Helper =>
  withCallback(
    (b, { instr }, _visit, callback) =>
      (record) =>
        helperObject(b, instr, name, record, { callback }),
  );

/**
 * `take` and `drop`: ToIntegerOrInfinity of the limit, where NaN and a negative one are the RangeError; what the
 * conversion throws and the RangeError both close the iterator, whose `next` is not read then.
 */
const overLimit =
  (name: LazyIteratorHelper): Helper =>
  (b, call) =>
  (r) => {
    const { instr, what, iterator } = call;
    const limit = operand(b, instr, call.args[0]);
    const slot = b.slot(`${what} limit`, INDEX);
    const [converted, remaining, zero, valid] = Array.from({ length: 4 }, b.fresh);
    const close = closeIterator(b, instr, what, iterator, "throw");
    return [
      ...limit.instrs,
      closingOnThrow(b, what, close, [
        ...truncatedNumber(b, instr, limit.value, converted),
        writeSlot(slot, converted),
      ]),
      readSlot(slot, remaining),
      numberConst(0, zero),
      booleanOf("f64.le", zero, remaining, valid),
      b.branch(
        valid,
        direct(b, call, (record) => helperObject(b, instr, name, record, { remaining })),
        (s) => [
          ...closeIterator(b, instr, what, iterator, "throw"),
          ...rangeErrorAnswer(b, instr, `${what} limit must be a non-negative number`, s),
        ],
        r,
        CARRIER,
      ),
    ];
  };

/** The lazy helpers of %IteratorPrototype%, each answering a helper object over its iterator. */
export const LAZY_HELPERS: Readonly<Record<LazyIteratorHelper, Helper>> = {
  map: overCallback("map"),
  filter: overCallback("filter"),
  take: overLimit("take"),
  drop: overLimit("drop"),
  flatMap: overCallback("flatMap"),
};

/** The record `pair` « iterator, next » holds. */
function recordIn(b: ObjectStaticBuilders, pair: IrValueId): RecordRead {
  const [iterator, next] = [argumentOf(b, pair, 0), argumentOf(b, pair, 1)];
  return { record: { iterator: iterator.value, next: next.value }, instrs: [...iterator.instrs, ...next.instrs] };
}

/**
 * GetIteratorFlattenable(`value`) (§7.4.5) for `what`, into `result` as its record « iterator, next »: an Object's
 * @@iterator, or the object itself where it has none; of a primitive, a String's where `strings`, else the TypeError.
 */
function flattenable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  value: IrValueId,
  strings: boolean,
  result: IrValueId,
): IrInstr[] {
  const pairOf =
    (read: () => RecordRead): Arm =>
    (r) => {
      const { instrs, record } = read();
      return [...instrs, ...vectorOf(b, [record.iterator, record.next], r)];
    };
  // An array's or a TypedArray's default iterator, which a loop would replace by its walk over indices, is made here.
  const created = (): RecordRead => {
    const iterator = b.fresh();
    const { instrs, record } = selfIterator(b, iterator);
    return { record, instrs: [...createIteratorObject(b, "Array", value, "values", iterator), ...instrs] };
  };
  const iterated: Iterated = (_values, _family, read) => pairOf(read ?? created);
  const iterate = (kind: CarrierKind): Arm =>
    iteratorMethodOf(
      b,
      instr,
      value,
      kind,
      what,
      iterated,
      pairOf(() => selfIterator(b, value)),
    );
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (isOrdinaryObject(kind) || kind === "function") return iterate(kind)(r);
    if (IS_OBJECT[kind] || (kind === "string" && strings && !holdsFamily(b.program, "stringIterator")))
      return b.abort(instr, `${what} over a ${kind}`, r);
    if (kind === "string" && strings) return iterate(kind)(r);
    return typeErrorAnswer(b, instr, `${what} result is not an object`, r);
  };
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}

/** One `next` of a helper object: what its helpers' steps share. */
interface Step {
  readonly b: ObjectStaticBuilders;
  readonly instr: IrInstr;
  readonly what: string;
  readonly visit: Visit;
  /** The slots of the count and of flatMap's inner record. */
  readonly count: number;
  readonly inner: number;
  /** The step yields `value`, or ends the iteration where `done`. */
  readonly settle: (value: IrValueId, done?: boolean) => IrInstr[];
  /** `steps`, which close the underlying iterator where they throw. */
  readonly closing: (steps: IrInstr[]) => IrInstr;
}

/** Get(`answer`, "value") into `value`. */
function readValue(b: ObjectStaticBuilders, answer: IrValueId, value: IrValueId): IrInstr[] {
  const read = getNamed(b, answer, "value", value);
  return [...read.instrs, read.get];
}

/** What each helper does with the iterator result `answer` of its underlying iterator, which is not done. */
const CONSUMERS: Readonly<Record<LazyIteratorHelper, (step: Step, answer: IrValueId) => IrInstr[]>> = {
  map: (step, answer) => visited(step, answer, (_value, mapped) => step.settle(mapped)),
  filter: (step, answer) =>
    visited(step, answer, (value, selected) => {
      const truth = step.b.fresh();
      return [
        step.b.intrinsic(step.instr, "js.value.to_boolean", [selected], truth),
        statementIf(truth, step.settle(value)),
      ];
    }),
  take: ({ b, settle }, answer) => {
    const value = b.fresh();
    return [...readValue(b, answer, value), ...settle(value)];
  },
  drop: (step, answer) => whereRemaining(step, [], CONSUMERS.take(step, answer)),
  flatMap: (step, answer) =>
    visited(step, answer, (_value, mapped) => {
      const record = step.b.fresh();
      return [...flattenable(step.b, step.instr, step.what, mapped, false, record), writeSlot(step.inner, record)];
    }),
};

/** The callback's answer on the value of `answer`, for `then`, whose count then moves on; both close where they throw. */
function visited(
  { b, visit, count, closing }: Step,
  answer: IrValueId,
  then: (value: IrValueId, answered: IrValueId) => IrInstr[],
): IrInstr[] {
  const [value, answered, index, following] = Array.from({ length: 4 }, b.fresh);
  return [
    ...readValue(b, answer, value),
    readSlot(count, index),
    closing([...visit(value, index, answered), ...then(value, answered)]),
    ...successor(b, index, following),
    writeSlot(count, following),
  ];
}

/** Where the remaining count is above 0, it less one and `some`, else `none`. */
function whereRemaining({ b, count }: Step, some: IrInstr[], none: IrInstr[]): IrInstr[] {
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

/** `take` before it reads a value: with none remaining it closes its iterator, and is done. */
function takeLimit(step: Step, iterator: IrValueId): IrInstr[] {
  const { b, instr, what, settle } = step;
  const absent = b.fresh();
  return whereRemaining(
    step,
    [],
    [
      ...closeIterator(b, instr, what, iterator, "normal"),
      b.intrinsic(instr, "js.value.undefined", [], absent),
      ...settle(absent, true),
    ],
  );
}

/** `active` holds where `inner` is a record; `then` runs there. */
function whereInner(b: ObjectStaticBuilders, instr: IrInstr, inner: IrValueId, then: IrInstr[]): IrInstr[] {
  const none = b.fresh();
  return [...b.anyKind(instr, ["undefined", "null"], inner, none), statementIf(none, [], then)];
}

/** `flatMap` before it reads a value: the next one of its inner iterator, which it drops once that is done. */
function innerStep({ b, instr, what, inner, settle, closing }: Step): IrInstr[] {
  const [held, answer, proceed, value, none] = Array.from({ length: 5 }, b.fresh);
  const { instrs, record } = recordIn(b, held);
  return [
    readSlot(inner, held, CARRIER),
    ...whereInner(b, instr, held, [
      ...instrs,
      closing([
        ...iteratorStep(b, instr, what, record, answer, proceed),
        statementIf(
          proceed,
          [...readValue(b, answer, value), ...settle(value)],
          [nullConst(none), writeSlot(inner, none)],
        ),
      ]),
    ]),
  ];
}

/** `steps` where the helper object's `kind` is `name`. */
function whereKind(b: ObjectStaticBuilders, kind: IrValueId, name: LazyIteratorHelper, steps: IrInstr[]): IrInstr[] {
  const [code, is] = [b.fresh(), b.fresh()];
  return [
    i32Const(LAZY_ITERATOR_HELPERS.indexOf(name), code),
    booleanOf("i32.eq", kind, code, is),
    statementIf(is, steps),
  ];
}

/** The method `name` of a helper object on `call`'s receiver: `run` of its state, unless it is completed or executes. */
function helperMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: LazyIteratorMethod,
  run: (state: IrValueId) => Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const { brand, tag } = LAZY_ITERATOR_OBJECTS.helper;
  const whole: Arm = (r) => {
    const [state, completed, executing] = [b.fresh(), b.fresh(), b.fresh()];
    const active: Arm = (s) => [
      ...b.anyKind(instr, ["undefined"], state, executing),
      b.branch(executing, (t) => typeErrorAnswer(b, instr, `${tag} is already running`, t), run(state), s, CARRIER),
    ];
    return [
      realmCall("js.object.iterator-object", [receiver], state),
      ...b.anyKind(instr, ["null"], state, completed),
      b.branch(completed, (s) => exhausted(b, instr, s), active, r, CARRIER),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND[brand], tag, name, whole, result);
}

/** %IteratorHelperPrototype%.next: the helper executes, one loop until a value settles, and is then suspended or done. */
function helperNext(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const what = "Iterator Helper next";
  const run =
    (state: IrValueId): Arm =>
    (r) => {
      const [countSlot, innerSlot] = [b.slot(`${what} count`, INDEX), b.slot(`${what} inner`, VALUE)];
      const [settledSlot, doneSlot] = [b.slot(`${what} settled`, FLAG), b.slot(`${what} done`, FLAG)];
      const valueSlot = b.slot(`${what} value`, VALUE);
      const { instrs, record } = recordIn(b, state);
      const [callback, inner] = [argumentOf(b, state, 2), argumentOf(b, state, 3)];
      const [absent, none, kind, start, zero, no, unsettled] = Array.from({ length: 7 }, b.fresh);
      const step: Step = {
        b,
        instr,
        what,
        count: countSlot,
        inner: innerSlot,
        visit: visitor(b, instr, what, callback.value, absent),
        settle: (value, done = false) => {
          const [ends, yes] = [b.fresh(), b.fresh()];
          return [
            writeSlot(valueSlot, value),
            booleanConst(done, ends),
            writeSlot(doneSlot, ends),
            booleanConst(true, yes),
            writeSlot(settledSlot, yes),
          ];
        },
        closing: (steps) => closingOnThrow(b, what, closeIterator(b, instr, what, record.iterator, "throw"), steps),
      };
      const whileUnsettled = (steps: IrInstr[]): IrInstr[] => {
        const settled = b.fresh();
        return [readSlot(settledSlot, settled, BOOLEAN), statementIf(settled, [], steps)];
      };
      const [answer, proceed] = [b.fresh(), b.fresh()];
      const pull = [
        ...iteratorStep(b, instr, what, record, answer, proceed),
        statementIf(
          proceed,
          LAZY_ITERATOR_HELPERS.flatMap((name) => whereKind(b, kind, name, CONSUMERS[name](step, answer))),
          step.settle(absent, true),
        ),
      ];
      const settled = b.fresh();
      const loop: IrInstr = {
        kind: "while.loop",
        cond: [
          readSlot(settledSlot, settled, BOOLEAN),
          { kind: "unary", op: "i32.eqz", rand: settled, result: unsettled, resultType: BOOLEAN },
        ],
        condValue: unsettled,
        body: [
          ...whereKind(b, kind, "take", takeLimit(step, record.iterator)),
          ...whereKind(b, kind, "flatMap", innerStep(step)),
          ...whileUnsettled(pull),
        ],
        result: null,
        resultType: null,
      };
      const [count, held, suspended, value, done] = Array.from({ length: 5 }, b.fresh);
      return [
        ...instrs,
        ...callback.instrs,
        ...inner.instrs,
        b.intrinsic(instr, "js.value.undefined", [], absent),
        nullConst(none),
        realmCall("js.object.iterator-kind", [receiver], kind),
        realmCall("js.object.iterator-index", [receiver], start),
        numberConst(0, zero),
        booleanConst(false, no),
        writeSlot(countSlot, start),
        writeSlot(settledSlot, no),
        writeSlot(innerSlot, none),
        ...whereInner(b, instr, inner.value, [writeSlot(innerSlot, inner.value)]),
        advance(receiver, absent, zero),
        closingOnThrow(b, `${what} completion`, [advance(receiver, none, zero)], [loop]),
        readSlot(countSlot, count),
        readSlot(innerSlot, held, CARRIER),
        readSlot(valueSlot, value, CARRIER),
        readSlot(doneSlot, done, BOOLEAN),
        statementIf(
          done,
          [advance(receiver, none, zero)],
          [
            ...vectorOf(b, [record.iterator, record.next, callback.value, held], suspended),
            advance(receiver, suspended, count),
          ],
        ),
        ...iterResult(b, instr, value, done, r),
      ];
    };
  return helperMethod(b, call, "next", run, result);
}

/**
 * %IteratorHelperPrototype%.return: flatMap's inner iterator is closed, then the underlying one, which what the first
 * throws closes too. The helper is completed before its iterator is closed where it had not started, else it executes.
 */
function helperReturn(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const what = "Iterator Helper return";
  const run =
    (state: IrValueId): Arm =>
    (r) => {
      const { instrs, record } = recordIn(b, state);
      const inner = argumentOf(b, state, 3);
      const innerRecord = recordIn(b, inner.value);
      const [none, zero, unstarted] = [b.fresh(), b.fresh(), b.fresh()];
      const complete = advance(receiver, none, zero);
      const closeOuter = (completion: "normal" | "throw") => closeIterator(b, instr, what, record.iterator, completion);
      return [
        ...instrs,
        ...inner.instrs,
        nullConst(none),
        numberConst(0, zero),
        ...b.anyKind(instr, ["undefined"], inner.value, unstarted),
        statementIf(unstarted, [complete], [advance(receiver, inner.value, zero)]),
        closingOnThrow(
          b,
          `${what} completion`,
          [complete],
          [
            ...whereInner(b, instr, inner.value, [
              ...innerRecord.instrs,
              closingOnThrow(
                b,
                what,
                closeOuter("throw"),
                closeIterator(b, instr, what, innerRecord.record.iterator, "normal"),
              ),
            ]),
            ...closeOuter("normal"),
          ],
        ),
        complete,
        ...exhausted(b, instr, r),
      ];
    };
  return helperMethod(b, call, "return", run, result);
}

/** Iterator.from (§27.1.3.2.1): the iterator of its argument where that is an %Iterator%, else a wrapper of its record. */
export function iteratorFrom(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const [pair, prototype, inherits] = [b.fresh(), b.fresh(), b.fresh()];
  const { instrs, record } = recordIn(b, pair);
  return [
    ...value.instrs,
    ...flattenable(b, instr, "Iterator.from", value.value, true, pair),
    ...instrs,
    ...b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, prototype),
    realmCall("js.object.inherits", [record.iterator, prototype], inherits),
    b.branch(
      inherits,
      (r) => [carried(record.iterator, r)],
      (r) => b.selectorCall(LAZY_ITERATOR_OBJECTS.wrapper.create, [pair], 0, r),
      result,
      CARRIER,
    ),
  ];
}

/** %WrapForValidIteratorPrototype%'s `name`: the wrapped iterator's `next`, or its `return` where it has one. */
const wrapperMethod =
  (name: LazyIteratorMethod) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr, receiver } = call;
    const { brand, prototype } = LAZY_ITERATOR_OBJECTS.wrapper;
    const what = `%${prototype}%.${name}`;
    const whole: Arm = (r) => {
      const pair = b.fresh();
      const { instrs, record } = recordIn(b, pair);
      const forward =
        (method: IrValueId): Arm =>
        (s) =>
          protocolCall(b, instr, what, name, method, record.iterator, [], s);
      const read: Arm = (s) => {
        const [method, absent] = [b.fresh(), b.fresh()];
        const get = getNamed(b, record.iterator, name, method);
        return [
          ...get.instrs,
          get.get,
          ...b.anyKind(instr, ["undefined", "null"], method, absent),
          b.branch(absent, (t) => exhausted(b, instr, t), forward(method), s, CARRIER),
        ];
      };
      return [
        realmCall("js.object.iterator-object", [receiver], pair),
        ...instrs,
        ...(name === "next" ? forward(record.next) : read)(r),
      ];
    };
    return requireReceiverBrand(b, call, REALM_BRAND[brand], prototype, name, whole, result);
  };

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
const ALGORITHMS: Readonly<Record<LazyIteratorKind, Readonly<Record<LazyIteratorMethod, Algorithm>>>> = {
  helper: { next: helperNext, return: helperReturn },
  wrapper: { next: wrapperMethod("next"), return: wrapperMethod("return") },
};
/** The methods of the iterators made over another: catalog id and algorithm. */
export const LAZY_ITERATOR_ALGORITHMS: readonly (readonly [id: string, algorithm: Algorithm])[] = (
  ["helper", "wrapper"] as const
).flatMap((kind) =>
  (["next", "return"] as const).map((name) => [lazyIteratorMethodId(kind, name), ALGORITHMS[kind][name]] as const),
);
