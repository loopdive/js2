// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 P1, #7352, #7557) The algorithms of the built-in methods a call answers by the callee's identity
 * (`dynamic-prototype-methods.ts` names them as rungs), each over a {@link BuiltinCall}: Object.prototype's
 * `hasOwnProperty`, `propertyIsEnumerable` and `isPrototypeOf`, `Array.isArray` and `Math.pow` (String.prototype's are
 * `string-method-algorithms.ts`). Their steps (ToPropertyKey, ToString) can call the program's code, which only the
 * program can run (`stringOf`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, I32, booleanConst, boxedBoolean, carried } from "./dynamic-value-chains.js";
import { F64 } from "./dynamic-value-types.js";
import { MEMBER_ACCESS_ARM, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { functionChainAnswer } from "./dynamic-function-operations.js";
import type { RadixArgument } from "./number-to-string-radix.js";
import { ownPropertyOfKind } from "./own-property-guards.js";

export type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * A call that may be of a built-in: its callee, its `this` and its arguments (`args[i]`, absent where the call passes
 * none; `radix`: the first as Number.prototype.toString reads it). A method call's receiver is never `undefined` or
 * `null` (the [[Get]] that read the callee threw); a `detached` one, the caller's `this`, may be any value.
 */
export interface BuiltinCall {
  readonly instr: Call;
  readonly callee: IrValueId;
  readonly receiver: IrValueId;
  readonly args: readonly IrValueId[];
  readonly radix?: RadixArgument;
  readonly argumentVector?: IrValueId;
  readonly detached: boolean;
}

/** Math.pow ignores surplus arguments after evaluation and converts both operands left to right. */
export function mathPow(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const numbers = [args[0], args[1]].map((value) => {
    const id = b.fresh();
    const body: IrInstr[] =
      value === undefined
        ? [{ kind: "const", value: { kind: "f64", value: NaN }, result: id, resultType: F64 }]
        : b.toNumber(instr, value, id);
    return { id, body };
  });
  const power = b.fresh();
  return [
    ...numbers.flatMap(({ body }) => body),
    b.intrinsic(
      instr,
      "math.pow",
      numbers.map(({ id }) => id),
      power,
    ),
    b.intrinsic(instr, "js.number.box", [power], result),
  ];
}

const constant =
  (answer: boolean) =>
  (result: IrValueId): IrInstr[] => [booleanConst(answer, result)];

export const isUncoercible = (kind: CarrierKind): boolean => MEMBER_ACCESS_ARM[kind] === "type-error";

/** The TypeError `message` for an `undefined` or `null` receiver, into the arm's unread answer. */
export const receiverTypeError = (
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  message: string,
  r: IrValueId,
): IrInstr[] =>
  typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(call.instr, "js.value.undefined", [], r));
const TO_OBJECT = "Cannot convert undefined or null to object";

/**
 * §20.1.3.2 / §20.1.3.4: ToPropertyKey(V) first, then ToObject(this value) and its own property `P` (enumerable too
 * for `propertyIsEnumerable`), answered per kind by {@link ownPropertyOfKind}.
 */
export function ownProperty(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: "hasOwnProperty" | "propertyIsEnumerable",
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const argument = call.args[0];
  const [text, key] = [b.fresh(), b.fresh()];
  const owned = ownPropertyOfKind(b, instr, b.program, {
    object: receiver,
    key,
    known: argument === undefined ? "undefined" : constantArgumentOf(b.definitions, argument),
    enumerable: method === "propertyIsEnumerable",
    operation: `Object.prototype.${method}`,
  });
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    isUncoercible(kind) ? receiverTypeError(b, call, TO_OBJECT, r) : owned(kind, r);
  return [
    // A missing argument is `undefined`, whose ToString is "undefined".
    ...(argument === undefined ? [b.text("undefined", text)] : toPropertyKey(b, instr, argument, text)),
    carried(text, key),
    ...b.kindChain(instr, receiver, result, arm, receiverKinds(b, call.receiver, call.detached), CARRIER),
  ];
}

/**
 * §20.1.3.3: a V that is not an object answers false before ToObject(this value); else V's [[Prototype]] chain is
 * walked for `this`. Only an ordinary object's chain can hold a value the program has (an error's included); a
 * function's holds the realm's built-in prototypes alone (`functionChainAnswer`).
 */
export function prototypeOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const argument = call.args[0];
  if (argument === undefined) return boxedBoolean(b, instr, constant(false), result);
  const walk = (kind: CarrierKind) =>
    isOrdinaryObject(kind)
      ? (s: IrValueId) => [realmCall("js.object.inherits", [argument, receiver], s)]
      : kind === "function"
        ? (s: IrValueId) => functionChainAnswer(b, instr, b.program, argument, receiver, constant(false), s, BOOLEAN)
        : constant(false);
  const onObject = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    b.kindChain(
      instr,
      receiver,
      r,
      (thisKind, s) =>
        isUncoercible(thisKind) ? receiverTypeError(b, call, TO_OBJECT, s) : boxedBoolean(b, instr, walk(kind), s),
      receiverKinds(b, call.receiver, call.detached),
      CARRIER,
    );
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    kind === "function" || isOrdinaryObject(kind) ? onObject(kind, r) : boxedBoolean(b, instr, constant(false), r);
  return b.kindChain(instr, argument, result, arm, b.kinds.kindsOf(argument), CARRIER);
}

/** (#7352) §23.1.2.2 IsArray of the call's first argument: the realm's array brand of an object, else `false`. */
export function isArray(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const argument = call.args[0];
  if (argument === undefined) return boxedBoolean(b, call.instr, constant(false), result);
  const brand = (s: IrValueId) => b.selectorCall("js.object.has-brand", [argument], REALM_BRAND.array, s);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    boxedBoolean(b, call.instr, isOrdinaryObject(kind) ? brand : constant(false), r);
  return b.kindChain(call.instr, argument, result, arm, b.kinds.kindsOf(argument), CARRIER);
}
