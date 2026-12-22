// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8371) The lazy helpers of %IteratorPrototype% (§27.1.4: `map`, `filter`, `take`, `drop`, `flatMap`) in the
 * dynamic-value legalization, with %IteratorHelperPrototype%'s `next` and `return` (§27.1.2.1).
 *
 * A helper object is a realm iterator object (`realm-iterator-bodies.ts`). Its object slot holds its state, the
 * argument vector « iterator, next, callback, inner » ({@link helperObject}), `null` once it is completed and `undefined`
 * while it executes; its index slot the count of values its callback has seen, or `take`'s and `drop`'s remaining; its
 * kind the helper. `inner` is `undefined` until the first `next`, then flatMap's inner record « iterator, next » or
 * `null` between two.
 */
import type { LazyIteratorMethod } from "../../runtime/contracts/iterator-objects.js";
import { LAZY_ITERATOR_HELPERS, type LazyIteratorHelper } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { LAZY_ITERATOR_OBJECTS, REALM_BRAND } from "./builtin-prototype-keys.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { iterResult } from "./dynamic-generators.js";
import { INDEX, VALUE, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import { flattenable, recordIn, type LazyIteratorMethods } from "./dynamic-iterator-from.js";
import { direct, visitor, overCallback, type Helper, type Visit } from "./dynamic-iterator-helper-calls.js";
import { exhausted } from "./dynamic-iterator-objects.js";
import { closeIterator, closingOnThrow, iteratorStep, type IteratorRecord } from "./dynamic-iterator-protocol.js";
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
import { BOOLEAN, CARRIER, F64, booleanConst, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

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

const lazyOverCallback = (name: LazyIteratorHelper): Helper =>
  overCallback(
    (b, { instr }, _visit, callback) =>
      (record) =>
        helperObject(b, instr, name, record, { callback }),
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
    const [converted, remaining, zero, most, unlimited] = Array.from({ length: 5 }, b.fresh);
    const [positive, safe, infinite, bounded, valid] = Array.from({ length: 5 }, b.fresh);
    const close = closeIterator(b, instr, what, iterator, "throw");
    return [
      ...limit.instrs,
      closingOnThrow(b, what, close, [
        ...truncatedNumber(b, instr, limit.value, converted),
        writeSlot(slot, converted),
      ]),
      readSlot(slot, remaining),
      numberConst(0, zero),
      numberConst(Number.MAX_SAFE_INTEGER, most),
      numberConst(Infinity, unlimited),
      booleanOf("f64.le", zero, remaining, positive),
      booleanOf("f64.le", remaining, most, safe),
      booleanOf("f64.eq", remaining, unlimited, infinite),
      booleanOf("i32.or", safe, infinite, bounded),
      booleanOf("i32.and", positive, bounded, valid),
      b.branch(
        valid,
        direct(b, call, (record) => helperObject(b, instr, name, record, { remaining })),
        (s) => [
          ...closeIterator(b, instr, what, iterator, "throw"),
          ...rangeErrorAnswer(b, instr, `${what} limit is out of range`, s),
        ],
        r,
        CARRIER,
      ),
    ];
  };

/** The lazy helpers of %IteratorPrototype%, each answering a helper object over its iterator. */
export const LAZY_HELPERS: Readonly<Record<LazyIteratorHelper, Helper>> = {
  map: lazyOverCallback("map"),
  filter: lazyOverCallback("filter"),
  take: lazyOverLimit("take"),
  drop: lazyOverLimit("drop"),
  flatMap: lazyOverCallback("flatMap"),
};

/** One `next` of a helper object: what its helpers' steps share. */
interface Step {
  readonly b: ObjectStaticBuilders;
  readonly instr: IrInstr;
  readonly what: string;
  readonly visit: Visit;
  /** The slots of the count, of flatMap's inner record, and of what the step settles on. */
  readonly count: number;
  readonly inner: number;
  readonly settled: number;
  readonly value: number;
  readonly done: number;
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

/** The {@link Step} of `what` over the underlying `iterator`, whose slots {@link helperNext} fills. */
function newStep(b: ObjectStaticBuilders, instr: IrInstr, what: string, iterator: IrValueId, visit: Visit): Step {
  const flag = (name: string): number => b.slot(`${what} ${name}`, FLAG);
  const [settled, done, value] = [flag("settled"), flag("done"), b.slot(`${what} value`, VALUE)];
  return {
    b,
    instr,
    what,
    visit,
    count: b.slot(`${what} count`, INDEX),
    inner: b.slot(`${what} inner`, VALUE),
    settled,
    value,
    done,
    settle: (answer, ends = false) => {
      const [end, yes] = [b.fresh(), b.fresh()];
      return [
        writeSlot(value, answer),
        booleanConst(ends, end),
        writeSlot(done, end),
        booleanConst(true, yes),
        writeSlot(settled, yes),
      ];
    },
    closing: (steps) => closingOnThrow(b, what, closeIterator(b, instr, what, iterator, "throw"), steps),
  };
}

/** The steps of the helper object of kind `kind`, over and over until one settles; `absent` is `undefined`. */
function untilSettled(step: Step, record: IteratorRecord, kind: IrValueId, absent: IrValueId): IrInstr {
  const { b, instr, what, settle, settled } = step;
  const [before, unsettled, within, answer, proceed] = Array.from({ length: 5 }, b.fresh);
  const pull = [
    ...iteratorStep(b, instr, what, record, answer, proceed),
    statementIf(
      proceed,
      LAZY_ITERATOR_HELPERS.flatMap((name) => whereKind(b, kind, name, CONSUMERS[name](step, answer))),
      settle(absent, true),
    ),
  ];
  return {
    kind: "while.loop",
    cond: [
      readSlot(settled, before, BOOLEAN),
      { kind: "unary", op: "i32.eqz", rand: before, result: unsettled, resultType: BOOLEAN },
    ],
    condValue: unsettled,
    body: [
      ...whereKind(b, kind, "take", takeLimit(step, record.iterator)),
      ...whereKind(b, kind, "flatMap", innerStep(step)),
      readSlot(settled, within, BOOLEAN),
      statementIf(within, [], pull),
    ],
    result: null,
    resultType: null,
  };
}

/** %IteratorHelperPrototype%.next: the helper executes, one loop until a value settles, and is then suspended or done. */
function helperNext(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const what = "Iterator Helper next";
  const run =
    (state: IrValueId): Arm =>
    (r) => {
      const { instrs, record } = recordIn(b, state);
      const [callback, inner] = [argumentOf(b, state, 2), argumentOf(b, state, 3)];
      const [absent, none, kind, start, zero, no] = Array.from({ length: 6 }, b.fresh);
      const step = newStep(b, instr, what, record.iterator, visitor(b, instr, what, callback.value, absent));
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
        writeSlot(step.count, start),
        writeSlot(step.settled, no),
        writeSlot(step.inner, none),
        ...whereInner(b, instr, inner.value, [writeSlot(step.inner, inner.value)]),
        advance(receiver, absent, zero),
        closingOnThrow(
          b,
          `${what} completion`,
          [advance(receiver, none, zero)],
          [untilSettled(step, record, kind, absent)],
        ),
        readSlot(step.count, count),
        readSlot(step.inner, held, CARRIER),
        readSlot(step.value, value, CARRIER),
        readSlot(step.done, done, BOOLEAN),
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
      const [none, absent, zero, unstarted] = Array.from({ length: 4 }, b.fresh);
      const complete = advance(receiver, none, zero);
      const closeOuter = (completion: "normal" | "throw") => closeIterator(b, instr, what, record.iterator, completion);
      return [
        ...instrs,
        ...inner.instrs,
        nullConst(none),
        b.intrinsic(instr, "js.value.undefined", [], absent),
        numberConst(0, zero),
        ...b.anyKind(instr, ["undefined"], inner.value, unstarted),
        statementIf(unstarted, [complete], [advance(receiver, absent, zero)]),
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

/** %IteratorHelperPrototype%'s methods. */
export const HELPER_METHODS: LazyIteratorMethods = { next: helperNext, return: helperReturn };
