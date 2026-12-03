// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 P1, #7352, #7557) The algorithms of the built-in methods a call answers by the callee's identity
 * (`dynamic-prototype-methods.ts` names them as rungs), each over a {@link BuiltinCall}: Object.prototype's
 * `hasOwnProperty`, `propertyIsEnumerable` and `isPrototypeOf`, `Array.isArray` and selected String.prototype methods. Their
 * steps (ToPropertyKey, ToString) can call the program's code, which only the program can run (`stringOf`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { foldMathExtrema, mathExtremaPlan, type MathExtrema } from "../../shared/contracts/math-extrema.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, I32, booleanConst, carried } from "./dynamic-value-chains.js";
import { F64 } from "./dynamic-value-types.js";
import { MEMBER_ACCESS_ARM, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { functionChainAnswer } from "./dynamic-function-operations.js";
import { closureCall } from "./dynamic-function-methods.js";
import type { RadixArgument } from "./number-to-string-radix.js";
import { unlessUnheldOwnKey } from "./own-property-guards.js";

export type Call = Extract<IrInstr, { kind: "call" }>;
type Arm = (result: IrValueId) => IrInstr[];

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

/** All arguments have been evaluated. Convert each in order, even after the result becomes NaN. */
export function mathExtrema(
  b: ObjectStaticBuilders,
  { instr, args, argumentVector }: BuiltinCall,
  name: MathExtrema,
  result: IrValueId,
): IrInstr[] {
  const { empty, intrinsic } = mathExtremaPlan(name);
  const number = (value: number, result: IrValueId): IrInstr => ({
    kind: "const",
    value: { kind: "f64", value },
    result,
    resultType: F64,
  });
  const box = (value: IrValueId) => b.intrinsic(instr, "js.number.box", [value], result);
  const step = (left: IrValueId, right: IrValueId, result: IrValueId) =>
    b.intrinsic(instr, intrinsic, [left, right], result);
  if (argumentVector === undefined) {
    const body: IrInstr[] = [];
    const operands = args.map((value) => {
      const numeric = b.fresh();
      body.push(...b.toNumber(instr, value, numeric));
      return numeric;
    });
    const reduce = (left: IrValueId, right: IrValueId) => {
      const next = b.fresh();
      body.push(step(left, right, next));
      return next;
    };
    const answer = foldMathExtrema(operands, reduce, () => {
      const initial = b.fresh();
      body.push(number(empty, initial));
      return initial;
    });
    return [...body, box(answer)];
  }
  const [initial, count, zero, one, index, available, argument, value, previous, next, advanced, answer] = Array.from(
    { length: 12 },
    b.fresh,
  );
  const position = b.slot("mathExtremaIndex", { kind: "f64" });
  const accumulator = b.slot("mathExtremaResult", { kind: "f64" });
  const load = (slotIndex: number, result: IrValueId): IrInstr => ({
    kind: "slot.read",
    slotIndex,
    result,
    resultType: F64,
  });
  const store = (slotIndex: number, value: IrValueId): IrInstr => ({
    kind: "slot.write",
    slotIndex,
    value,
    result: null,
    resultType: null,
  });
  return [
    closureCall(IR_CLOSURE_ARGUMENT_COUNT, [argumentVector], count, F64),
    number(empty, initial),
    number(0, zero),
    number(1, one),
    store(position, zero),
    store(accumulator, initial),
    {
      kind: "while.loop",
      cond: [
        load(position, index),
        { kind: "binary", op: "f64.lt", lhs: index, rhs: count, result: available, resultType: BOOLEAN },
      ],
      condValue: available,
      body: [
        closureCall(IR_CLOSURE_ARGUMENT, [argumentVector, index], argument),
        ...b.toNumber(instr, argument, value),
        load(accumulator, previous),
        step(previous, value, next),
        store(accumulator, next),
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: advanced, resultType: F64 },
        store(position, advanced),
      ],
      result: null,
      resultType: null,
    },
    load(accumulator, answer),
    box(answer),
  ];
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
  return stringMethodReceiver(b, call, "trim", trimmed, result);
}

/** ToString of the receiver and search string precede ToIntegerOrInfinity of the position. */
export function indexOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, position],
  } = call;
  return stringMethodReceiver(
    b,
    call,
    "indexOf",
    (r) => {
      const [text, needle, haystackRef, needleRef] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
      const [offset, found, number] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...b.stringOf(instr, receiver, text),
        ...(search === undefined ? [b.text("undefined", needle)] : b.stringOf(instr, search, needle)),
        carried(text, haystackRef),
        carried(needle, needleRef),
        ...stringOffset(b, instr, position, offset),
        realmCall("js.object.string-index-of", [haystackRef, needleRef, offset], found),
        { kind: "unary", op: "f64.convert_i32_s", rand: found, result: number, resultType: F64 },
        b.intrinsic(instr, "js.number.box", [number], r),
      ];
    },
    result,
  );
}

/** Read a UTF-16 code unit from ToString(this) at ToIntegerOrInfinity(position). */
export function charCodeAt(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [position],
  } = call;
  return stringMethodReceiver(
    b,
    call,
    "charCodeAt",
    (r) => {
      const [text, ref, offset, code] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
      return [
        ...b.stringOf(instr, receiver, text),
        carried(text, ref),
        ...stringOffset(b, instr, position, offset),
        realmCall("js.object.string-char-code-at", [ref, offset], code),
        b.intrinsic(instr, "js.number.box", [code], r),
      ];
    },
    result,
  );
}

/** Positions outside the signed-i32 range are outside all native strings. NaN and undefined select index zero. */
function stringOffset(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  position: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  if (position === undefined) return [{ kind: "const", value: { kind: "i32", value: 0 }, result, resultType: I32 }];
  const number = b.fresh();
  return [
    ...b.toNumber(instr, position, number),
    { kind: "unary", op: "i32.trunc_sat_f64_s", rand: number, result, resultType: I32 },
  ];
}

function stringMethodReceiver(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: string,
  algorithm: Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const uncoercible = receiverKinds(b, receiver, call.detached).filter(isUncoercible);
  if (uncoercible.length === 0) return algorithm(result);
  const refused = b.fresh();
  return [
    ...b.anyKind(instr, uncoercible, receiver, refused),
    b.branch(
      refused,
      (r) => receiverTypeError(b, call, `String.prototype.${name} called on null or undefined`, r),
      algorithm,
      result,
      CARRIER,
    ),
  ];
}
