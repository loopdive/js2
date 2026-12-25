// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8401) The async iteration of a frame (`async/async-iteration.ts`) on the record slots of `dynamic-iterator-record.ts`,
 * whose frame awaits between the calls expanded here (`dynamic-async-iteration-helper.ts`). An iterable with an
 * `@@asyncIterator` has the family `async`: a call of its iterator's method gives the raw answer, which the frame awaits
 * before `IR_DYN_ASYNC_ITERATOR_ANSWER` reads it. Any other iterable has the family of its sync iterator, whose result
 * object `IR_DYN_SYNC_ITERATOR_CALL` gives. Where the iterator has no `throw` or `return`, [[Done]] is set and the
 * answer is the value to go on with.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { arrayLikeItems } from "./dynamic-array-like.js";
import { asyncGeneratorMethod } from "./dynamic-async-generators.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import {
  byIterableKind,
  iteratorMethodOf,
  notIterable,
  symbolMethodOf,
  type IteratedFamily,
} from "./dynamic-for-of.js";
import { doneResult } from "./dynamic-generators.js";
import { readSlot, writeSlot } from "./dynamic-index-loop.js";
import {
  iteratorFromMethod,
  iteratorMethodCall,
  missingThrow,
  recordOf,
  requireObject,
  type InPlaceMethod,
  type IteratorRecord,
  type ProtocolMethod,
} from "./dynamic-iterator-protocol.js";
import {
  FAMILY_CODES,
  byFamily,
  byMode,
  openIteration,
  readRecord,
  slotsOf,
  syncStep,
  writeConst,
  writeDone,
  writeRecord,
} from "./dynamic-iterator-record.js";
import { WHAT } from "./dynamic-shared-iteration.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { PROMISE_ID } from "./dynamic-promise-capability.js";
import { promiseResolve } from "./dynamic-promise-statics.js";
import { operand } from "./dynamic-realm-calls.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanOf, carried, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The iterator the @@asyncIterator `method` answers for `iterable`: %AsyncIteratorPrototype%'s is `iterable` itself. */
function asyncIteratorOf(b: ObjectStaticBuilders, instr: IrInstr, iterable: IrValueId, method: IrValueId): Arm {
  const called: Arm = (r) => iteratorFromMethod(b, instr, WHAT, iterable, method, r, "asyncIterator");
  const own = () => identityTest(b, instr, ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID, method, (r) => [carried(iterable, r)]);
  return builtinMethodChain(b, holdsFamily(b.program, "asyncGenerator") ? [own] : [], called, CARRIER);
}

/** GetIterator(`iterable`, async) (§7.4.4), where an `iterable` with neither method is `lacking`. */
const openAsyncIterator = (
  b: ObjectStaticBuilders,
  instr: Call,
  lacking: (iterable: IrValueId, kind: CarrierKind) => Arm,
): IrInstr[] =>
  openIteration(b, instr, (iterable, opened) => {
    const write = writeRecord(b, slotsOf(b, instr.result!), iterable);
    const openAsync = (method: IrValueId): Arm =>
      write("async", () => recordOf(b, asyncIteratorOf(b, instr, iterable, method)));
    // Each branch that finds no method builds an arm of its own, with its own values.
    const sync =
      (kind: CarrierKind): Arm =>
      (r) =>
        iteratorMethodOf(b, instr, iterable, kind, WHAT, opened, lacking(iterable, kind))(r);
    return byIterableKind(b, instr, iterable, WHAT, (kind) =>
      symbolMethodOf(b, instr, iterable, kind, WHAT, "asyncIterator", openAsync, sync(kind)),
    )(instr.result!);
  });

/** `IR_DYN_ASYNC_ITERATOR_OPEN(iterable)`: a value with neither method is GetIterator's TypeError. */
export const dynamicAsyncIteratorOpen = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  openAsyncIterator(b, instr, () => notIterable(b, instr));

/** (#8415) `IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE(items)`: a value with neither method is an array-like. */
export const dynamicAsyncIteratorOrArrayLike = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  openAsyncIterator(b, instr, (items, kind) => (r) => [
    ...writeConst(b, slotsOf(b, instr.result!).family, (code) => i32Const(FAMILY_CODES.arrayLike, code)),
    ...arrayLikeItems(b, instr, items, kind, WHAT)(r),
  ]);

/** Whether the iteration `instr` asks about has the family `family`. */
const isFamily =
  (family: keyof typeof FAMILY_CODES) =>
  (b: ObjectStaticBuilders, instr: Call): IrInstr[] => {
    const [current, code] = [b.fresh(), b.fresh()];
    return [
      readSlot(slotsOf(b, instr.args[0]!).family, current, I32),
      i32Const(FAMILY_CODES[family], code),
      booleanOf("i32.eq", current, code, instr.result!),
    ];
  };

/** `IR_DYN_ASYNC_ITERATION(iteration)`: whether its iterator is an async one. */
export const dynamicAsyncIteration = isFamily("async");

/** (#8415) `IR_DYN_ITERATION_ARRAY_LIKE(iteration)`: whether the opened value was an array-like. */
export const dynamicIterationArrayLike = isFamily("arrayLike");

/** `IR_DYN_ITERATOR_LACKS_METHOD(iteration)`: whether the last call found no `throw` or `return`. */
export const dynamicIteratorLacksMethod = (b: ObjectStaticBuilders, instr: Call): IrInstr[] => [
  readSlot(slotsOf(b, instr.args[0]!).done, instr.result!, BOOLEAN),
];

/**
 * `IR_DYN_SYNC_ITERATOR_CALL(iteration, mode[, received])`: the sync iterator's result object. A walk over indices sets
 * [[Done]] at its end, which a `next` clears again: here the slot means a missing method.
 */
export function dynamicSyncIteratorCall(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [iteration, mode, received] = instr.args as [IrValueId, IrValueId, IrValueId?];
  const slots = slotsOf(b, iteration);
  const call = (family: IteratedFamily, name: ProtocolMethod): IrInstr[] => [
    ...syncStep(b, instr, slots, family, name, received, writeDone(b, slots, true)),
    ...(name === "next" ? writeDone(b, slots, false) : []),
  ];
  return [
    ...byFamily(b, slots, (family) => byMode(b, mode, (name) => call(family, name))),
    readSlot(slots.value, instr.result!, CARRIER),
  ];
}

/** `IR_DYN_SYNC_ITERATOR_VALUE(value)`: PromiseResolve(%Promise%, value) (§27.1.5.4 step 6). */
export function dynamicSyncIteratorValue(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const ctor = b.fresh();
  return [...b.realmIntrinsic(PROMISE_ID, ctor), ...promiseResolve(b, instr, ctor, instr.args[0]!, instr.result!)];
}

/**
 * The async iterator's method `name` called with `received` where there is one. Without a `return` the answer is
 * `received`; without a `throw` it is that of the iterator's `return`, and with neither the protocol violation.
 */
function asyncCall(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: ProtocolMethod,
  record: IteratorRecord,
  received: IrValueId | undefined,
  lacking: IrInstr[],
): Arm {
  const further = (method: ProtocolMethod): readonly InPlaceMethod[] =>
    holdsFamily(b.program, "asyncGenerator")
      ? [[realmMethodId("AsyncGeneratorPrototype", method), (call, r) => asyncGeneratorMethod(b, method, call, r)]]
      : [];
  const call = (method: ProtocolMethod, args: readonly IrValueId[], missing: Arm): Arm => {
    const protocol = { missing, checked: false, further: further(method) };
    return (r) => iteratorMethodCall(b, instr, WHAT, method, record, args, protocol, r);
  };
  const missing: Arm = (r) => {
    if (name === "throw") return [...lacking, ...call("return", [], (s) => missingThrow(b, instr, [], s))(r)];
    const value = operand(b, instr, received);
    return [...lacking, ...value.instrs, carried(value.value, r)];
  };
  return call(name, received === undefined ? [] : [received], missing);
}

/** `IR_DYN_ASYNC_ITERATOR_CALL(iteration, mode[, received])`: the async iterator's raw answer, which the frame awaits. */
export function dynamicAsyncIteratorCall(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [iteration, mode, received] = instr.args as [IrValueId, IrValueId, IrValueId?];
  const slots = slotsOf(b, iteration);
  const { record, instrs } = readRecord(b, slots);
  return [
    ...instrs,
    ...byMode(b, mode, (name) => {
      const answer = b.fresh();
      return [
        ...asyncCall(b, instr, name, record, received, writeDone(b, slots, true))(answer),
        writeSlot(slots.value, answer),
      ];
    }),
    readSlot(slots.value, instr.result!, CARRIER),
  ];
}

/**
 * `IR_DYN_ASYNC_ITERATOR_ANSWER(iteration, mode, awaited)`: the result object of a call whose awaited answer is `awaited`,
 * which must be an Object. Where the iterator had no `return` it is the done result of `awaited`; where it had no
 * `throw`, its close ends in the protocol violation.
 */
export function dynamicAsyncIteratorAnswer(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [iteration, mode, awaited] = instr.args as [IrValueId, IrValueId, IrValueId];
  const slots = slotsOf(b, iteration);
  const lacks = b.fresh();
  const checked = (r: IrValueId): IrInstr[] => requireObject(b, instr, awaited, "Iterator result is not an object", r);
  const written = (answer: Arm): IrInstr[] => {
    const value = b.fresh();
    return [...answer(value), writeSlot(slots.value, value)];
  };
  const withoutMethod = byMode(b, mode, (name) =>
    written((r) =>
      name === "return" ? doneResult(b, instr, awaited, r) : missingThrow(b, instr, checked(b.fresh()), r),
    ),
  );
  return [
    readSlot(slots.done, lacks, BOOLEAN),
    statementIf(lacks, withoutMethod, written(checked)),
    readSlot(slots.value, instr.result!, CARRIER),
  ];
}
