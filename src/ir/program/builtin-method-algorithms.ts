// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 P1, #7352, #7557) The algorithms of the built-in methods a call answers by the callee's identity
 * (`dynamic-prototype-methods.ts` names them as rungs), each over a {@link BuiltinCall}: Object.prototype's
 * `hasOwnProperty`, `propertyIsEnumerable` and `isPrototypeOf`, `Array.isArray` and `String.prototype.trim`. Their
 * steps (ToPropertyKey, ToString) can call the program's code, which only the program can run (`stringOf`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { NativeMathFunction } from "../../runtime/contracts/native-realm-catalog.js";
import { INTRINSIC_DEFINITIONS } from "../core/intrinsics.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried } from "./dynamic-value-chains.js";
import { F64 } from "./dynamic-value-types.js";
import { MEMBER_ACCESS_ARM, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { functionChainAnswer } from "./dynamic-function-operations.js";
import type { RadixArgument } from "./number-to-string-radix.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";

export type Call = Extract<IrInstr, { kind: "call" }>;
type Arm = (result: IrValueId) => IrInstr[];

/**
 * A call that may be of a built-in: its callee, its `this` and its arguments (`args[i]`, absent where the call passes
 * none; `radix`: the first as Number.prototype.toString reads it). A method call's receiver is never `undefined` or
 * `null` (the [[Get]] that read the callee threw); a `detached` one, the caller's `this`, may be any value. (#7676)
 * `vector`: the argument vector `args` were read off, whose count is known only at run time (one past it reads
 * `undefined`, and it may hold more).
 */
export interface BuiltinCall {
  readonly instr: Call;
  readonly callee: IrValueId;
  readonly receiver: IrValueId;
  readonly args: readonly IrValueId[];
  readonly radix?: RadixArgument;
  readonly detached: boolean;
  readonly vector?: IrValueId;
}

/** `value`, the realm's Boolean of `test`, boxed into the carrier `result`. */
function boxed(b: ObjectStaticBuilders, instr: Call, test: (value: IrValueId) => IrInstr[], result: IrValueId) {
  const value = b.fresh();
  return [...test(value), b.intrinsic(instr, "js.boolean.box", [value], result)];
}
const constant =
  (answer: boolean) =>
  (result: IrValueId): IrInstr[] => [booleanConst(answer, result)];

const isUncoercible = (kind: CarrierKind): boolean => MEMBER_ACCESS_ARM[kind] === "type-error";

/** The TypeError `message` for an `undefined` or `null` receiver, into the arm's unread answer. */
const receiverTypeError = (b: ObjectStaticBuilders, call: BuiltinCall, message: string, r: IrValueId): IrInstr[] =>
  typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(call.instr, "js.value.undefined", [], r));
const TO_OBJECT = "Cannot convert undefined or null to object";

/**
 * §20.1.3.2 / §20.1.3.4: ToPropertyKey(V) first, then ToObject(this value) and its own property `P` (enumerable too
 * for `propertyIsEnumerable`). An ordinary object's or a function's own properties are the kernel's; a number's or a
 * Boolean's wrapper owns none; a string's own `length` and indices need the String exotic the realm lacks: the run-time
 * abort.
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
  const enumerable = method === "propertyIsEnumerable";
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    switch (MEMBER_ACCESS_ARM[kind]) {
      case "object":
      case "function": {
        const own = (s: IrValueId) =>
          boxed(b, instr, (t) => b.selectorCall("js.object.has-own", [receiver, key], Number(enumerable), t), s);
        const known = argument === undefined ? "undefined" : constantArgumentOf(b.definitions, argument);
        return unlessUnheldOwnKey(b, instr, b.program, receiver, known, own)(r);
      }
      case "type-error":
        return receiverTypeError(b, call, TO_OBJECT, r);
      default:
        return kind === "number" || kind === "boolean"
          ? boxed(b, instr, constant(false), r)
          : b.abort(instr, `Object.prototype.${method} on a string: needs its own length and index properties`, r);
    }
  };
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
  if (argument === undefined) return boxed(b, instr, constant(false), result);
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
        isUncoercible(thisKind) ? receiverTypeError(b, call, TO_OBJECT, s) : boxed(b, instr, walk(kind), s),
      receiverKinds(b, call.receiver, call.detached),
      CARRIER,
    );
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    kind === "function" || isOrdinaryObject(kind) ? onObject(kind, r) : boxed(b, instr, constant(false), r);
  return b.kindChain(instr, argument, result, arm, b.kinds.kindsOf(argument), CARRIER);
}

/** (#7352) §23.1.2.2 IsArray of the call's first argument: the realm's array brand of an object, else `false`. */
export function isArray(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const argument = call.args[0];
  if (argument === undefined) return boxed(b, call.instr, constant(false), result);
  const brand = (s: IrValueId) => b.selectorCall("js.object.has-brand", [argument], REALM_BRAND.array, s);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    boxed(b, call.instr, isOrdinaryObject(kind) ? brand : constant(false), r);
  return b.kindChain(call.instr, argument, result, arm, b.kinds.kindsOf(argument), CARRIER);
}

/**
 * §22.1.3.32 String.prototype.trim: RequireObjectCoercible(this value), then TrimString of its ToString (the
 * program's code where it is an object, `stringOf`), written once for every kind the receiver may hold.
 */
export function trim(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const trimmed: Arm = (r) => {
    const [text, ref] = [b.fresh(), b.fresh()];
    return [...b.stringOf(instr, receiver, text), carried(text, ref), realmCall("js.object.string-trim", [ref], r)];
  };
  const uncoercible = receiverKinds(b, call.receiver, call.detached).filter(isUncoercible);
  if (uncoercible.length === 0) return trimmed(result);
  const refused = b.fresh();
  return [
    ...b.anyKind(instr, uncoercible, receiver, refused),
    b.branch(
      refused,
      (r) => receiverTypeError(b, call, "String.prototype.trim called on null or undefined", r),
      trimmed,
      result,
      CARRIER,
    ),
  ];
}

/** (#7676) §21.3.2.24-25: the functions that read every argument, each with its answer for none. */
const VARIADIC_MATH: Partial<Record<NativeMathFunction, number>> = { max: -Infinity, min: Infinity };

/**
 * (#7676) §21.3.2 `Math.<name>`: ToNumber of each argument the function reads, in order (a missing one is NaN), then
 * its intrinsic, the one a folded call runs (`realm-static-call.ts`). `max` and `min` fold every converted argument
 * from the left, starting from their answer for none; off an argument vector they are the run-time abort.
 */
export function mathFunction(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: NativeMathFunction,
  result: IrValueId,
): IrInstr[] {
  const { instr } = call;
  const id = `math.${name}` as const;
  const none = VARIADIC_MATH[name];
  if (none !== undefined && call.vector !== undefined)
    return b.abort(instr, `Math.${name} called through a value`, result);
  const f64 = (value: number, r: IrValueId): IrInstr => ({
    kind: "const",
    value: { kind: "f64", value },
    result: r,
    resultType: F64,
  });
  const read =
    none === undefined
      ? Array.from(INTRINSIC_DEFINITIONS[id].signature.params, (_, index) => call.args[index])
      : call.args;
  const numbers = read.map(() => b.fresh());
  const applied: IrInstr[] = [];
  const apply = (operands: readonly IrValueId[]): IrValueId => {
    const value = b.fresh();
    applied.push(b.intrinsic(instr, id, operands, value));
    return value;
  };
  const seed = b.fresh();
  const value = none === undefined ? apply(numbers) : numbers.reduce((folded, n) => apply([folded, n]), seed);
  return [
    ...read.flatMap((argument, index) =>
      argument === undefined ? [f64(NaN, numbers[index]!)] : b.toNumber(instr, argument, numbers[index]!),
    ),
    ...(none === undefined ? [] : [f64(none, seed)]),
    ...applied,
    b.intrinsic(instr, "js.number.box", [value], result),
  ];
}
