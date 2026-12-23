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
import { asyncGeneratorMethod } from "./dynamic-async-generators.js";
import { realmMethodId } from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { byIterableKind, symbolMethodOf, syncIterationOf, type IteratedFamily } from "./dynamic-for-of.js";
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
  WHAT,
  byFamily,
  byMode,
  openIteration,
  slotsOf,
  syncStep,
  writeConst,
  writeDone,
} from "./dynamic-iterator-record.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand } from "./dynamic-realm-calls.js";
import { I32, i32Const, type Arm } from "./dynamic-value-chains.js";
import { holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanOf, carried, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The iterator the @@asyncIterator `method` answers for `iterable`: %AsyncIteratorPrototype%'s is `iterable` itself. */
function asyncIteratorOf(b: ObjectStaticBuilders, instr: IrInstr, iterable: IrValueId, method: IrValueId): Arm {
  const called: Arm = (r) => iteratorFromMethod(b, instr, WHAT, iterable, method, r, "asyncIterator");
  const own = () => identityTest(b, instr, ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID, method, (r) => [carried(iterable, r)]);
  return builtinMethodChain(b, holdsFamily(b.program, "asyncGenerator") ? [own] : [], called, CARRIER);
}

/** `IR_DYN_ASYNC_ITERATOR_OPEN(iterable)`: GetIterator(`iterable`, async) (§7.4.4). */
export const dynamicAsyncIteratorOpen = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  openIteration(b, instr, (iterable, opened) => {
    const slots = slotsOf(b, instr.result!);
    const openAsync =
      (method: IrValueId): Arm =>
      (r) => {
        const { instrs, record } = recordOf(b, asyncIteratorOf(b, instr, iterable, method));
        return [
          ...writeConst(b, slots.family, (code) => i32Const(FAMILY_CODES.async, code)),
          ...instrs,
          writeSlot(slots.iterator, record.iterator),
          writeSlot(slots.next, record.next),
          carried(iterable, r),
        ];
      };
    // Each branch that finds no method builds an arm of its own, with its own values.
    const sync = syncIterationOf(b, instr, iterable, WHAT, opened);
    return byIterableKind(b, instr, iterable, WHAT, (kind) =>
      symbolMethodOf(b, instr, iterable, kind, WHAT, "asyncIterator", openAsync, (r) => sync(kind)(r)),
    )(instr.result!);
  });

/** `IR_DYN_ASYNC_ITERATION(iteration)`: whether its iterator is an async one. */
export function dynamicAsyncIteration(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [family, code] = [b.fresh(), b.fresh()];
  return [
    readSlot(slotsOf(b, instr.args[0]!).family, family, I32),
    i32Const(FAMILY_CODES.async, code),
    booleanOf("i32.eq", family, code, instr.result!),
  ];
}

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
  const record = { iterator: b.fresh(), next: b.fresh() };
  return [
    readSlot(slots.iterator, record.iterator, CARRIER),
    readSlot(slots.next, record.next, CARRIER),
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
