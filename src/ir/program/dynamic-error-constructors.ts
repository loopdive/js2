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
 * defines `message` (or none). A call and a construct answer alike (step 1: NewTarget is the active function). (#8108)
 * A second argument is `options`, whose `cause` InstallErrorCause defines ({@link installErrorCause}). Any other callee
 * holding the constructor (through a variable) reaches the dispatcher, whose built-in arm is the run-time abort.
 *
 * (#8096) AggregateError (§20.5.7.1.1) takes `errors`, `message` and `options`: after the message and its cause,
 * IterableToList of `errors` (the realm's iteration, `forEachIterated`: an iterable other than a realm array is its
 * named abort) is its own `errors` array, non-enumerable. Promise.any rejects with one ({@link aggregateError}).
 * (#8459) SuppressedError takes `error`, `suppressed` and `message`, and no `options`: after the message, the first two
 * are its own non-enumerable `error` and `suppressed`, in that order.
 *
 * Premise re-proof. C2's `instanceof` and P1's `isPrototypeOf` answer `false` for a function's chain because it holds
 * only realm objects no program obtains. With the Error family held, `%Error%` is a value and a NativeError
 * constructor's [[Prototype]] (§20.5.6.2): so where a value may be an error, a function's chain answers `false` unless
 * the prototype sought is `%Error%`, which is the run-time abort (`functionChainAnswer`, `dynamic-function-operations.ts`); `%Error%` is the one
 * value on a function's chain a program can hold (`F.prototype = Error; TypeError instanceof F`).
 */
import { NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId, type RealmConstructor } from "./builtin-prototype-keys.js";
import { createDataElement, emptyArray } from "./dynamic-array-like.js";
import { forEachIterated } from "./dynamic-for-of.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import { hasProperty, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, operand, realmCall, unlessUndefined, type RealmConstruction } from "./dynamic-realm-calls.js";
import { CARRIER, carried, holdsObject, type ChainBuilders } from "./dynamic-value-chains.js";
import { objectKinds } from "./dynamic-value-kinds.js";
import { numberConst, statementIf } from "./dynamic-value-types.js";

const AGGREGATE_ERROR = realmConstructorId("AggregateError") as RealmConstructor<"error">;
const SUPPRESSED_ERROR = realmConstructorId("SuppressedError") as RealmConstructor<"error">;
/** (#8459) SuppressedError's operands before `message`, each its own property of that name. */
const SUPPRESSED_ERROR_KEYS = ["error", "suppressed"] as const;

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

/** CreateNonEnumerableDataPropertyOrThrow(`error`, `key`, `value`) (§20.5.8.1, §20.5.7.1.1 step 5). */
function defineHidden(b: ErrorBuilders, error: IrValueId, key: IrValueId, value: IrValueId): IrInstr[] {
  const word = b.fresh();
  return [
    numberConst(NON_ENUMERABLE_DATA_DESCRIPTOR, word),
    realmCall("js.object.define-data", [error, key, value, word]),
  ];
}

/** `error`'s own non-enumerable `name`, `value` (`errors`, `error`, `suppressed`). */
function defineOwn(b: ErrorBuilders, error: IrValueId, name: string, value: IrValueId): IrInstr[] {
  const { key, instrs } = namedKey(b, name);
  return [...instrs, ...defineHidden(b, error, key, value)];
}

/**
 * (#8108) InstallErrorCause(`error`, `options`) (§20.5.8.1): HasProperty and Get of an object `options`' `cause`, own
 * or inherited, each a proxy's trap where `options` may be one.
 */
function installErrorCause(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  error: IrValueId,
  options: IrValueId,
): IrInstr[] {
  const object = holdsObject(b, instr, options);
  if (object.known === false) return [];
  const [target, has, cause] = [b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(target, objectKinds(b.kinds.kindsOf(options)));
  const { key, instrs } = namedKey(b, "cause");
  return [
    ...object.instrs,
    statementIf(object.cond, [
      carried(options, target),
      ...instrs,
      ...hasProperty(b, instr, target, key, has, "cause"),
      statementIf(has, [
        ...computedMemberAccess(b.memberAccess, { instr, recv: target, key, mode: { kind: "read" } }, cause),
        ...defineHidden(b, error, key, cause),
      ]),
    ]),
  ];
}

/** (#8096) A new AggregateError without a message whose `errors` is the realm array `errors` into `result`. */
export function aggregateError(b: ErrorBuilders, errors: IrValueId, result: IrValueId): IrInstr[] {
  const absent = b.fresh();
  return [
    noMessage(absent),
    ...createError(b, AGGREGATE_ERROR, absent, result),
    ...defineOwn(b, result, "errors", errors),
  ];
}

/** `error`'s own `error` and `suppressed`, in the order of {@link SUPPRESSED_ERROR_KEYS}. */
const defineSuppression = (b: ErrorBuilders, error: IrValueId, values: readonly IrValueId[]): IrInstr[] =>
  SUPPRESSED_ERROR_KEYS.flatMap((name, index) => defineOwn(b, error, name, values[index]!));

/**
 * (#8565) A new SuppressedError of `error`, thrown by a disposal while `suppressed` was pending, into `result`. Its
 * message is V8's: the specification leaves it open.
 */
export function suppressedError(
  b: ErrorBuilders,
  error: IrValueId,
  suppressed: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [text, message] = [b.fresh(), b.fresh()];
  return [
    b.text("An error was suppressed during disposal", text),
    carried(text, message),
    ...createError(b, SUPPRESSED_ERROR, message, result),
    ...defineSuppression(b, result, [error, suppressed]),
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

/** AggregateError's own `errors` on the new `error`: IterableToList(`iterable`) as an array (§20.5.7.1.1 steps 4-5). */
function ownErrors(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  error: IrValueId,
  iterable: IrValueId | undefined,
): IrInstr[] {
  const [source, list] = [operand(b, instr, iterable), b.fresh()];
  return [
    ...source.instrs,
    ...emptyArray(b, list),
    ...forEachIterated(b, instr, source.value, "AggregateError", (value, index) =>
      createDataElement(b, list, index, value),
    ),
    ...defineOwn(b, error, "errors", list),
  ];
}

/** (#8459) SuppressedError's own `error` and `suppressed` of its first operands on the new `error`. */
function ownSuppression(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  error: IrValueId,
  operands: readonly IrValueId[],
): IrInstr[] {
  const own = SUPPRESSED_ERROR_KEYS.map((_, index) => operand(b, instr, operands[index]));
  return [
    ...own.flatMap(({ instrs }) => instrs),
    ...defineSuppression(
      b,
      error,
      own.map(({ value }) => value),
    ),
  ];
}

/**
 * `X(message, options)` / `new X(message, options)` of the Error constructor `ctor`, (#8096)
 * `AggregateError(errors, message, options)`, (#8459) `SuppressedError(error, suppressed, message)`, into the
 * instruction's result.
 */
export function dynamicErrorConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"error">,
  args: readonly IrValueId[],
): IrInstr[] {
  const error = instr.result!;
  const create = (message?: IrValueId, options?: IrValueId): IrInstr[] => [
    ...errorWithMessage(b, instr, ctor, message, error),
    ...(options === undefined ? [] : installErrorCause(b, instr, error, options)),
  ];
  switch (ctor.name) {
    case "AggregateError":
      return [...create(args[1], args[2]), ...ownErrors(b, instr, error, args[0])];
    case "SuppressedError":
      return [...create(args[2]), ...ownSuppression(b, instr, error, args)];
    default:
      return create(args[0], args[1]);
  }
}
