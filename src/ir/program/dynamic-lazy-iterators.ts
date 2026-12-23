// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8361) %IteratorHelperPrototype%'s `next` and `return` (§27.1.2.1) in the dynamic-value legalization, over the state
 * `dynamic-iterator-helper-object.ts` keeps. Both run every kind of helper object; what one kind does where it has no
 * inner iterator is its row of {@link PULLS}.
 */
import type { LazyIteratorMethod } from "../../runtime/contracts/iterator-objects.js";
import { HELPER_OBJECT_KINDS, type HelperObjectKind } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { LAZY_ITERATOR_OBJECTS, REALM_BRAND } from "./builtin-prototype-keys.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { iterResult } from "./dynamic-generators.js";
import { INDEX, VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { openNext } from "./dynamic-iterator-concat.js";
import { recordIn, type HelperStep } from "./dynamic-iterator-helper-object.js";
import { exhausted } from "./dynamic-iterator-objects.js";
import { closeIterator, closingOnThrow, iteratorStep } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, getNamed, realmCall, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import { i32Const, type Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, booleanConst, booleanOf, nullConst, statementIf } from "./dynamic-value-types.js";

/** What a helper object of each kind does with its `source` where it has no inner iterator. */
const PULLS: Readonly<Record<HelperObjectKind, (step: HelperStep, source: IrValueId) => IrInstr[]>> = {
  concat: openNext,
};

/** The {@link PULLS} row of the kind the selector `kind` names; the last one unguarded. */
function pull(step: HelperStep, kind: IrValueId, source: IrValueId): IrInstr[] {
  const { b } = step;
  const [last, ...rest] = HELPER_OBJECT_KINDS.map((name) => PULLS[name](step, source));
  return rest.reduce((otherwise, steps, index) => {
    const [code, is] = [b.fresh(), b.fresh()];
    return [i32Const(index + 1, code), booleanOf("i32.eq", kind, code, is), statementIf(is, steps, otherwise)];
  }, last!);
}

/** `then` where `inner` is a record. */
function whereOpen(b: ObjectStaticBuilders, instr: IrInstr, inner: IrValueId, then: IrInstr[]): IrInstr[] {
  const none = b.fresh();
  return [...b.anyKind(instr, ["null"], inner, none), statementIf(none, [], then)];
}

/** The next value of the inner iterator, if there is one; it is dropped once it is done. */
function innerStep({ b, instr, inner, settle }: HelperStep, what: string): IrInstr[] {
  const [held, answer, proceed, value, none] = Array.from({ length: 5 }, b.fresh);
  const { instrs, record } = recordIn(b, held);
  const read = getNamed(b, answer, "value", value);
  return [
    readSlot(inner, held, CARRIER),
    ...whereOpen(b, instr, held, [
      ...instrs,
      ...iteratorStep(b, instr, what, record, answer, proceed),
      statementIf(proceed, [...read.instrs, read.get, ...settle(value)], [nullConst(none), writeSlot(inner, none)]),
    ]),
  ];
}

/** The object slot `state` and the index slot `count` of the helper object `receiver` written. */
const advance = (receiver: IrValueId, state: IrValueId, count: IrValueId): IrInstr =>
  realmCall("js.object.iterator-advance", [receiver, state, count]);

/** What a run of a suspended helper object holds: its state's parts, and the writes that move it on. */
interface Resumed {
  readonly inner: IrValueId;
  readonly source: IrValueId;
  readonly count: IrValueId;
  readonly suspend: (inner: IrValueId, count: IrValueId) => IrInstr[];
  readonly complete: IrInstr;
}

/**
 * The method `name` of a helper object on `call`'s receiver: a completed one answers the done result, one that executes
 * the TypeError, and a suspended one `run`, which executes, and completes it where it throws.
 */
function helperMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: LazyIteratorMethod,
  run: (resumed: Resumed, what: string) => { readonly steps: IrInstr[]; readonly answer: Arm },
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const { brand, tag } = LAZY_ITERATOR_OBJECTS.helper;
  const what = `${tag} ${name}`;
  const resume =
    (state: IrValueId): Arm =>
    (r) => {
      const [inner, source] = [argumentOf(b, state, 0), argumentOf(b, state, 1)];
      const [count, executes, completed] = [b.fresh(), b.fresh(), b.fresh()];
      const complete = advance(receiver, completed, count);
      const suspend = (held: IrValueId, following: IrValueId): IrInstr[] => {
        const next = b.fresh();
        return [...vectorOf(b, [held, source.value], next), advance(receiver, next, following)];
      };
      const resumed = { inner: inner.value, source: source.value, count, suspend, complete };
      const { steps, answer } = run(resumed, what);
      return [
        ...inner.instrs,
        ...source.instrs,
        b.intrinsic(instr, "js.value.undefined", [], executes),
        nullConst(completed),
        realmCall("js.object.iterator-index", [receiver], count),
        advance(receiver, executes, count),
        closingOnThrow(b, what, [complete], steps),
        ...answer(r),
      ];
    };
  const whole: Arm = (r) => {
    const [state, completed, executing] = [b.fresh(), b.fresh(), b.fresh()];
    const active: Arm = (s) => [
      ...b.anyKind(instr, ["undefined"], state, executing),
      b.branch(executing, (t) => typeErrorAnswer(b, instr, `${tag} is already running`, t), resume(state), s, CARRIER),
    ];
    return [
      realmCall("js.object.iterator-object", [receiver], state),
      ...b.anyKind(instr, ["null"], state, completed),
      b.branch(completed, (s) => exhausted(b, instr, s), active, r, CARRIER),
    ];
  };
  return requireReceiverBrand(b, call, REALM_BRAND[brand], tag, name, whole, result);
}

/** The slots of a {@link HelperStep}, and those it settles in. */
function stepSlots(b: ObjectStaticBuilders, instr: IrInstr, what: string) {
  const flag = (name: string): number => b.slot(`${what} ${name}`, { kind: "i32" });
  const [settled, done, value] = [flag("settled"), flag("done"), b.slot(`${what} value`, VALUE)];
  const end = (answer: IrValueId, ends: boolean): IrInstr[] => {
    const [last, yes] = [b.fresh(), b.fresh()];
    return [
      writeSlot(value, answer),
      booleanConst(ends, last),
      writeSlot(done, last),
      booleanConst(true, yes),
      writeSlot(settled, yes),
    ];
  };
  const step: HelperStep = {
    b,
    instr,
    count: b.slot(`${what} count`, INDEX),
    inner: b.slot(`${what} inner`, VALUE),
    settle: (answer) => end(answer, false),
    finish: () => {
      const absent = b.fresh();
      return [b.intrinsic(instr, "js.value.undefined", [], absent), ...end(absent, true)];
    },
  };
  return { step, settled, done, value };
}

/** %IteratorHelperPrototype%.next: steps until one settles, then the helper object is suspended, or completed. */
function helperNext(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const run = ({ inner, source, count, suspend, complete }: Resumed, what: string) => {
    const { step, settled, done, value } = stepSlots(b, instr, what);
    const [kind, no, before, unsettled, within] = Array.from({ length: 5 }, b.fresh);
    const loop: IrInstr = {
      kind: "while.loop",
      cond: [
        readSlot(settled, before, BOOLEAN),
        { kind: "unary", op: "i32.eqz", rand: before, result: unsettled, resultType: BOOLEAN },
      ],
      condValue: unsettled,
      body: [
        ...innerStep(step, what),
        readSlot(settled, within, BOOLEAN),
        statementIf(within, [], pull(step, kind, source)),
      ],
      result: null,
      resultType: null,
    };
    const steps = [
      realmCall("js.object.iterator-kind", [receiver], kind),
      booleanConst(false, no),
      writeSlot(settled, no),
      writeSlot(step.count, count),
      writeSlot(step.inner, inner),
      loop,
    ];
    const answer: Arm = (r) => {
      const [following, held, yielded, ended] = Array.from({ length: 4 }, b.fresh);
      return [
        readSlot(step.count, following),
        readSlot(step.inner, held, CARRIER),
        readSlot(value, yielded, CARRIER),
        readSlot(done, ended, BOOLEAN),
        statementIf(ended, [complete], suspend(held, following)),
        ...iterResult(b, instr, yielded, ended, r),
      ];
    };
    return { steps, answer };
  };
  return helperMethod(b, call, "next", run, result);
}

/** %IteratorHelperPrototype%.return: the inner iterator is closed, and the helper object is completed. */
function helperReturn(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const run = ({ inner, complete }: Resumed, what: string) => {
    const { instrs, record } = recordIn(b, inner);
    return {
      steps: whereOpen(b, instr, inner, [...instrs, ...closeIterator(b, instr, what, record.iterator, "normal")]),
      answer: ((r) => [complete, ...exhausted(b, instr, r)]) as Arm,
    };
  };
  return helperMethod(b, call, "return", run, result);
}

/** %IteratorHelperPrototype%'s methods. */
export const HELPER_METHODS: Readonly<
  Record<LazyIteratorMethod, (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[]>
> = { next: helperNext, return: helperReturn };
