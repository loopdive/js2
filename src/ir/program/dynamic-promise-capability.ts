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
 * constructor other than %Promise% is.
 */
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { constructOr } from "./dynamic-function-operations.js";
import { primitiveBase } from "./dynamic-member-reads.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { createResolvingFunctions, promiseFunction } from "./dynamic-promise-jobs.js";
import {
  TO_OBJECT,
  argumentOf,
  callbackCall,
  getNamed,
  namedKey,
  realmCall,
  typeErrorAnswer,
  vectorOf,
} from "./dynamic-realm-calls.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { MEMBER_ACCESS_ARM, type CarrierKind } from "./dynamic-value-kinds.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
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
    const test = b.holds(instr, fn, ["function"]);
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
  const capability: Arm = (r) => vectorOf(b, [promise, resolve.value, reject.value], r);
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...vectorOf(b, [absent, absent], record),
    ...promiseFunction(b, instr, "executor", [record], executor),
    ...constructOr(b.functionOperations, instr, ctor, [executor], notConstructor)(promise),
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
 * Get(`receiver`, "then") of a primitive: what the program defines on the realm object each kind reads through
 * (`primitiveBase`), as pristine Object.prototype and wrapper prototypes own no `then`. `undefined` where no kind of
 * `receiver` has such an object, so none has a `then`.
 */
function thenOfPrimitive(b: ObjectStaticBuilders, instr: IrInstr, receiver: IrValueId): Arm | undefined {
  const kinds = b.kinds.kindsOf(receiver).filter((kind) => MEMBER_ACCESS_ARM[kind] === "primitive");
  const base = (kind: CarrierKind) => primitiveBase(b.memberAccess, kind);
  if (kinds.every((kind) => base(kind) === undefined)) return undefined;
  const { key, instrs } = namedKey(b, "then");
  const read = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    const [id, prototype] = [base(kind), b.fresh()];
    return id === undefined
      ? [b.intrinsic(instr, "js.value.undefined", [], r)]
      : [...b.realmIntrinsic(id, prototype), realmCall("js.object.get", [prototype, key, receiver], r)];
  };
  return (r) => [...instrs, ...b.kindChain(instr, receiver, r, read, kinds, CARRIER)];
}

/**
 * Invoke(`receiver`, "then", `args`) (§7.3.20) into `result`, for `method`. GetV's ToObject throws for `undefined` and
 * `null`; a primitive without a `then` ({@link thenOfPrimitive}) is Call's TypeError.
 */
export function invokeThen(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  receiver: IrValueId,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [then, inherited] = [b.fresh(), b.fresh()];
  const read = getNamed(b, receiver, "then", then);
  const object = holdsObject(b, instr, receiver);
  const nullish = b.holds(instr, receiver, ["undefined", "null"]);
  const invoke: Arm = (r) => [...read.instrs, read.get, ...callbackCall(b, instr, method, then, receiver, args, r)];
  const readInherited = thenOfPrimitive(b, instr, receiver);
  const primitiveThen: Arm = readInherited
    ? (r) => [...readInherited(inherited), ...callbackCall(b, instr, method, inherited, receiver, args, r)]
    : (r) => typeErrorAnswer(b, instr, `${method}: the value's then is not a function`, r);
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
  const [ctor, key, species] = Array.from({ length: 3 }, b.fresh);
  const read = getNamed(b, receiver, "constructor", ctor);
  const intrinsic: Arm = (r) => b.realmIntrinsic(defaultId, r);
  const unset = (value: IrValueId, kinds: readonly CarrierKind[], otherwise: Arm): Arm => {
    const test = b.holds(instr, value, kinds);
    return (r) => [...test.instrs, b.branch(test.cond, intrinsic, otherwise, r, CARRIER)];
  };
  const fromSpecies: Arm = (r) => [
    ...wellKnownSymbol(b, "species", key),
    realmCall("js.object.get", [ctor, key, ctor], species),
    ...unset(species, ["undefined", "null"], (s) => [carried(species, s)])(r),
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
  return [...read.instrs, read.get, ...unset(ctor, ["undefined"], defined)(result)];
}
