// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8091) What the Promise family's prototype methods and statics share beyond the jobs: NewPromiseCapability of any
 * constructor (§27.2.1.5) with its GetCapabilitiesExecutor built-in, Invoke(value, "then", …) (§7.3.20) and (#8096)
 * a promise's SpeciesConstructor (§7.3.22), which `then` and `finally` read.
 *
 * A PromiseCapability record is an argument vector `[promise, resolve, reject]` ({@link CAPABILITY}). %Promise%'s is
 * made in place: a new promise and its resolving functions, which is what its [[Construct]] with the executor
 * yields. Any other constructor is [[Construct]]ed with the executor, a function of the anonymous built-in over the
 * record `[resolve, reject]` it fills; the construction is `new`'s (`constructOr`), whose run-time abort a built-in
 * constructor other than %Promise% is, or (#8684) a proxy's (`constructThroughProxies`).
 */
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { constructOr } from "./dynamic-function-operations.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { constructThroughProxies } from "./dynamic-proxy-invocation.js";
import { createResolvingFunctions, promiseFunction } from "./dynamic-promise-jobs.js";
import { getNamedOf } from "./dynamic-object-operations.js";
import { TO_OBJECT, argumentOf, callbackCall, realmCall, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { MEMBER_ACCESS_ARM, type CarrierKind } from "./dynamic-value-kinds.js";
import { readSymbolProperty, wellKnownSymbol } from "./dynamic-symbol.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

export const PROMISE_ID = realmConstructorId("Promise")!.id;

/** The elements of a PromiseCapability record. */
const CAPABILITY = Object.freeze({ promise: 0, resolve: 1, reject: 2 } as const);

/** Element `field` of the capability `capability`. */
export const capabilityOf = (
  b: ObjectStaticBuilders,
  capability: IrValueId,
  field: keyof typeof CAPABILITY,
): { readonly value: IrValueId; readonly instrs: IrInstr[] } => argumentOf(b, capability, CAPABILITY[field]);

/** %Promise%'s capability: a new pending promise and its resolving functions. */
function intrinsicCapability(b: ObjectStaticBuilders, instr: IrInstr, result: IrValueId): IrInstr[] {
  const promise = b.fresh();
  const resolving = createResolvingFunctions(b, instr, promise);
  return [
    realmCall("js.object.create-promise", [], promise),
    ...resolving.instrs,
    ...vectorOf(b, [promise, resolving.resolve, resolving.reject], result),
  ];
}

/**
 * Steps 2-10 for the constructor `ctor` other than %Promise%: [[Construct]] with the executor over a fresh record, then
 * the record's two functions, each of which must be callable.
 */
function constructedCapability(b: ObjectStaticBuilders, instr: IrInstr, ctor: IrValueId, result: IrValueId): IrInstr[] {
  const [absent, record, executor, promise] = Array.from({ length: 4 }, b.fresh);
  const [resolve, reject] = [argumentOf(b, record, 0), argumentOf(b, record, 1)];
  const callable = (fn: IrValueId, then: Arm): Arm => {
    const test = b.callable(instr, fn);
    return (r) => [
      ...test.instrs,
      b.branch(
        test.cond,
        then,
        (s) => typeErrorAnswer(b, instr, "Promise resolve or reject function is not callable", s),
        r,
        CARRIER,
      ),
    ];
  };
  const notConstructor: Arm = (r) =>
    typeErrorAnswer(b, instr, "Promise capability of a value that is not a constructor", r);
  const construct = constructOr(b.functionOperations, instr, ctor, [executor], notConstructor);
  const capability: Arm = (r) => vectorOf(b, [promise, resolve.value, reject.value], r);
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...vectorOf(b, [absent, absent], record),
    ...promiseFunction(b, instr, "executor", [record], executor),
    ...constructThroughProxies(b, instr, ctor, [executor], construct)(promise),
    ...resolve.instrs,
    ...reject.instrs,
    ...callable(resolve.value, callable(reject.value, capability))(result),
  ];
}

/** NewPromiseCapability(`ctor`) (§27.2.1.5) into `result`: its TypeError where `ctor` is no constructor. */
export const newPromiseCapability = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctor: IrValueId,
  result: IrValueId,
): IrInstr[] =>
  builtinMethodChain(
    b,
    [() => identityTest(b, instr, PROMISE_ID, ctor, (r) => intrinsicCapability(b, instr, r))],
    (r) => constructedCapability(b, instr, ctor, r),
    CARRIER,
  )(result);

/**
 * The [[Call]] of a GetCapabilitiesExecutor function (§27.2.1.5 steps 4.a-e) on its record and its two arguments:
 * a TypeError where either element is set already, else both are stored.
 */
export function capabilityExecutor(
  b: ObjectStaticBuilders,
  { instr, args }: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const [record, resolve, reject] = args as [IrValueId, IrValueId, IrValueId];
  const [resolveSlot, rejectSlot] = [argumentOf(b, record, 0), argumentOf(b, record, 1)];
  const resolveUnset = b.holds(instr, resolveSlot.value, ["undefined"]);
  const rejectUnset = b.holds(instr, rejectSlot.value, ["undefined"]);
  const [first, second] = [b.fresh(), b.fresh()];
  const store: Arm = (r) => [
    numberConst(0, first),
    realmCall("js.object.promise-record-set", [record, first, resolve]),
    numberConst(1, second),
    realmCall("js.object.promise-record-set", [record, second, reject]),
    b.intrinsic(instr, "js.value.undefined", [], r),
  ];
  const settled: Arm = (r) => typeErrorAnswer(b, instr, "Promise executor has already been invoked", r);
  return [
    ...resolveSlot.instrs,
    ...rejectSlot.instrs,
    ...resolveUnset.instrs,
    ...rejectUnset.instrs,
    b.branch(
      resolveUnset.cond,
      (r) => [b.branch(rejectUnset.cond, store, settled, r, CARRIER)],
      settled,
      result,
      CARRIER,
    ),
  ];
}

/**
 * Whether no primitive's `then` can be set in this program: it obtains no realm object a primitive reads through
 * (`primitiveBase`), and pristine Object.prototype and wrapper prototypes own no `then`.
 */
const primitivesLackThen = (b: ObjectStaticBuilders): boolean =>
  Object.entries(MEMBER_ACCESS_ARM).every(
    ([kind, arm]) => arm !== "primitive" || primitiveBase(b.memberAccess, kind as CarrierKind) === undefined,
  );

/**
 * Invoke(`receiver`, "then", `args`) (§7.3.20) into `result`, for `method`. GetV's ToObject throws for `undefined` and
 * `null`; another primitive's `then` is `undefined`, Call's TypeError, where the program cannot set one
 * ({@link primitivesLackThen}), else the run-time abort.
 */
export function invokeThen(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  receiver: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const then = b.fresh();
  const read = getNamedOf(b, receiver, "then", then);
  const object = holdsObject(b, instr, receiver);
  const nullish = b.holds(instr, receiver, ["undefined", "null"]);
  const invoke: Arm = (r) => [...read.instrs, read.get, ...callbackCall(b, instr, method, then, receiver, args, r)];
  const primitiveThen: Arm = primitivesLackThen(b)
    ? (s) => typeErrorAnswer(b, instr, `${method}: the value's then is not a function`, s)
    : (s) => b.abort(instr, `${method} on a primitive`, s);
  const primitive: Arm = (r) => [
    ...nullish.instrs,
    b.branch(nullish.cond, (s) => typeErrorAnswer(b, instr, TO_OBJECT, s), primitiveThen, r, CARRIER),
  ];
  return [...object.instrs, b.branch(object.cond, invoke, primitive, result, CARRIER)];
}

/** The capability's `field` function called with `argument` for its effects (`Call(capability.[[field]], undefined, «argument»)`). */
export function callCapability(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  capability: IrValueId,
  field: "resolve" | "reject",
  argument: IrValueId,
): IrInstr[] {
  const fn = capabilityOf(b, capability, field);
  const absent = b.fresh();
  return [
    ...fn.instrs,
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...callbackCall(b, instr, "Promise capability", fn.value, absent, [argument], b.fresh()),
  ];
}

/**
 * SpeciesConstructor (§7.3.22) into `result`: the default intrinsic where `constructor` is `undefined` or has
 * an `undefined` or `null` @@species; a `constructor` that is no object is a TypeError. The default constructor itself skips
 * the read of its @@species, whose getter answers it, unless the program holds Symbols and so can redefine it.
 */
export function speciesConstructor(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  result: IrValueId,
  defaultId: string = PROMISE_ID,
): IrInstr[] {
  const [ctor, key, species, absent] = Array.from({ length: 4 }, b.fresh);
  const read = getNamedOf(b, receiver, "constructor", ctor);
  const intrinsic: Arm = (r) => b.realmIntrinsic(defaultId, r);
  const fromSpecies: Arm = (r) => [
    ...wellKnownSymbol(b, "species", key),
    ...readSymbolProperty(b, instr, ctor, key, ["undefined", "null"], species, absent),
    b.branch(absent, intrinsic, (s) => [carried(species, s)], r, CARRIER),
  ];
  const object = holdsObject(b, instr, ctor);
  const defined: Arm = (r) => [
    ...object.instrs,
    b.branch(
      object.cond,
      builtinMethodChain(
        b,
        b.admitted.includes("symbol") ? [] : [() => identityTest(b, instr, defaultId, ctor, intrinsic)],
        fromSpecies,
        CARRIER,
      ),
      (s) =>
        typeErrorAnswer(
          b,
          instr,
          defaultId === PROMISE_ID
            ? "The promise's constructor is not an object"
            : defaultId === REGEXP_ID
              ? "The RegExp constructor property is not an object"
              : "ArrayBuffer constructor is not an object",
          s,
        ),
      r,
      CARRIER,
    ),
  ];
  const unset = b.holds(instr, ctor, ["undefined"]);
  return [...read.instrs, read.get, ...unset.instrs, b.branch(unset.cond, intrinsic, defined, result, CARRIER)];
}
