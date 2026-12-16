// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1) The Error family on the dynamic-value legalization.
 *
 * Construction. `X(m)` and `new X(m)` with `X` the unchanged global Error constructor lower as F2's call and C2's
 * `dyn.construct` through the identifier's value, which is the realm's `js.object.intrinsic(<X>)`
 * (`identifier-read.ts` proves the global pristine). A call or construct whose callee is that value is §20.5.1.1 /
 * §20.5.6.1.1 here: the arguments are already evaluated (the front end, left to right); OrdinaryCreateFromConstructor
 * reads nothing a program can observe (`X.prototype` is read only and non-configurable), so creating the object after
 * ToString is the same; ToString(message) runs once and only for a message that is not `undefined` (the program's
 * `stringOf`: a message object's `toString` is called, and its throw is catchable); the realm's `js.object.create-error`
 * defines `message` (or none). A call and a construct answer alike (step 1: NewTarget is the active function). A second
 * argument (ES2022 `options`, whose `cause` InstallErrorCause reads) refuses by name. Any other callee holding the
 * constructor (through a variable) reaches the dispatcher, whose built-in arm is the run-time abort.
 *
 * (#8096) AggregateError (§20.5.7.1.1) takes `errors` first and `message` second: after the message, IterableToList of
 * `errors` (the realm's iteration, `forEachIterated`: an iterable other than a realm array is its named abort) is its
 * own `errors` array, non-enumerable. Promise.any rejects with one ({@link aggregateError}).
 *
 * Premise re-proof. C2's `instanceof` and P1's `isPrototypeOf` answer `false` for a function's chain because it holds
 * only realm objects no program obtains. With the Error family held, `%Error%` is a value and a NativeError
 * constructor's [[Prototype]] (§20.5.6.2): so where a value may be an error, a function's chain answers `false` unless
 * the prototype sought is `%Error%`, which is the run-time abort (`functionChainAnswer`, `dynamic-function-operations.ts`); `%Error%` is the one
 * value on a function's chain a program can hold (`F.prototype = Error; TypeError instanceof F`).
 */
import { FULL_DATA_DESCRIPTOR, NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId, type RealmConstructor } from "./builtin-prototype-keys.js";
import { defineIndex } from "./dynamic-array-like.js";
import { forEachIterated } from "./dynamic-for-of.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, operand, realmCall, unlessUndefined, type RealmConstruction } from "./dynamic-realm-calls.js";
import { CARRIER, carried, type ChainBuilders } from "./dynamic-value-chains.js";
import { gap } from "./dynamic-value-gap.js";
import { numberConst } from "./dynamic-value-types.js";

const AGGREGATE_ERROR = realmConstructorId("AggregateError") as RealmConstructor<"error">;

type ErrorBuilders = Pick<ChainBuilders, "fresh" | "text" | "selectorCall">;

/** A new error of `ctor` with the `message` carrier (null: none) into `result` (`js.object.create-error`). */
const createError = (b: ErrorBuilders, ctor: RealmConstructor<"error">, message: IrValueId, result: IrValueId) =>
  b.selectorCall("js.object.create-error", [message], ctor.selector, result);

/** The null carrier, `js.object.create-error`'s message where none was given. */
const noMessage = (result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "null", ty: CARRIER },
  result,
  resultType: CARRIER,
});

/** DefinePropertyOrThrow(`error`, "errors", {writable, !enumerable, configurable, `errors`}) (§20.5.7.1.1 step 5). */
function defineErrors(b: ErrorBuilders, error: IrValueId, errors: IrValueId): IrInstr[] {
  const { key, instrs } = namedKey(b, "errors");
  const word = b.fresh();
  return [
    ...instrs,
    numberConst(NON_ENUMERABLE_DATA_DESCRIPTOR, word),
    realmCall("js.object.define-data", [error, key, errors, word]),
  ];
}

/** (#8096) A new AggregateError without a message whose `errors` is the realm array `errors` into `result`. */
export function aggregateError(b: ErrorBuilders, errors: IrValueId, result: IrValueId): IrInstr[] {
  const absent = b.fresh();
  return [noMessage(absent), ...createError(b, AGGREGATE_ERROR, absent, result), ...defineErrors(b, result, errors)];
}

/** IterableToList(`iterable`) as CreateArrayFromList of it into `result` (§20.5.7.1.1 steps 4-5). */
function listedErrors(b: ObjectStaticBuilders, instr: IrInstr, iterable: IrValueId, result: IrValueId): IrInstr[] {
  const [empty, word] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, empty),
    realmCall("js.object.create-array", [empty], result),
    numberConst(FULL_DATA_DESCRIPTOR, word),
    ...forEachIterated(b, instr, iterable, "AggregateError", (value, index) =>
      defineIndex(b, result, index, value, word),
    ),
  ];
}

/** A new error of `ctor` with ToString(`message`) as its own `message`, none where it is `undefined`, into `result`. */
function errorWithMessage(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"error">,
  message: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const none = (r: IrValueId): IrInstr[] => {
    const absent = b.fresh();
    return [noMessage(absent), ...createError(b, ctor, absent, r)];
  };
  const converted =
    (held: IrValueId) =>
    (r: IrValueId): IrInstr[] => {
      const [text, value] = [b.fresh(), b.fresh()];
      return [...b.stringOf(instr, held, text), carried(text, value), ...createError(b, ctor, value, r)];
    };
  return unlessUndefined(b, instr, message, { absent: none, present: converted }, result, CARRIER);
}

/**
 * `X(message)` / `new X(message)` of the Error constructor `ctor`, (#8096) `AggregateError(errors, message)`, into the
 * instruction's result.
 */
export function dynamicErrorConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"error">,
  args: readonly IrValueId[],
): IrInstr[] {
  const aggregate = ctor === AGGREGATE_ERROR;
  const [errors, message, options] = aggregate ? args : [undefined, ...args];
  if (options !== undefined) gap(`${ctor.name} with ${aggregate ? "a third" : "a second"} argument (options.cause)`);
  if (!aggregate) return errorWithMessage(b, instr, ctor, message, instr.result!);
  const [error, list] = [b.fresh(), b.fresh()];
  const iterable = operand(b, instr, errors);
  return [
    ...errorWithMessage(b, instr, ctor, message, error),
    ...iterable.instrs,
    ...listedErrors(b, instr, iterable.value, list),
    ...defineErrors(b, error, list),
    carried(error, instr.result!),
  ];
}
