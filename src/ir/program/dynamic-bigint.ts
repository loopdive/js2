// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7732) The BigInt family on the dynamic-value legalization: `BigInt(v)` (§21.2.1.1), thisBigIntValue's two methods
 * (§21.2.3.3, §21.2.3.4) and a BigInt's ToString. A BigInt's carrier is the realm's canonical narrow or wide one
 * (`native-bigint.ts`); its parse and format are the realm's exact rows (`js.object.bigint-from-string`,
 * `js.object.bigint-to-string`).
 *
 * `BigInt(v)` takes `v` by its kind: a string is StringToBigInt (a SyntaxError where the realm answers null), a number
 * or a Boolean NumberToBigInt (a RangeError for a non-integral one; a Boolean is 0 or 1), a BigInt itself, `undefined`
 * and `null` the TypeError, an object its ToPrimitive(v, number), but in a program that refuses that conversion
 * (`namesUnheldSymbol`) the run-time abort. An integral number outside the narrow carrier has no exact producer: the
 * run-time abort. `new BigInt(v)` is the TypeError (step 1).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall, syntaxErrorAnswer, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { RealmConstruction, RealmConstructionBuilders } from "./dynamic-realm-calls.js";
import type { FunctionMethodBuilders } from "./dynamic-function-methods.js";
import { BIGINT, choose } from "./dynamic-operand-kinds.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { ADD_ROLE, namesUnheldSymbol, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { radixToString, type RadixArgument } from "./number-to-string-radix.js";

type Arm = (result: IrValueId) => IrInstr[];

/** V8's message of the TypeError ToNumber of a BigInt throws (§7.1.4 step 3). */
export const BIGINT_TO_NUMBER = "Cannot convert a BigInt value to a number";

/** (#7486) The reasons of the BigInt run-time aborts. */
export const BIGINT_ABORT = {
  represented: "a BigInt in a parameter or result the compiler represents as a Number",
  object: "BigInt(v) of an object in a program that names 'Symbol'",
  wide: "BigInt(v) of an integral number outside the narrow carrier [-2^63, 2^63)",
} as const;

/** The exact format of the BigInt `value` in the f64 radix `radix` (2–36), a carrier, into `result`. */
const format = (value: IrValueId, radix: IrValueId, result: IrValueId): IrInstr =>
  realmCall("js.object.bigint-to-string", [value, radix], result);

/** The exact radix-10 format of the BigInt `value`, a carrier holding a string, into `result`. */
export function bigintDigits(b: ChainBuilders, value: IrValueId, result: IrValueId): IrInstr[] {
  const ten = b.fresh();
  b.kinds.learn(result, ["string"]);
  return [numberConst(10, ten), format(value, ten, result)];
}

/** (#7732) ToString of the BigInt `value`: its exact radix-10 format, a native string, into `result`. */
export function bigintText(b: ChainBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const digits = b.fresh();
  return [...bigintDigits(b, value, digits), b.intrinsic(instr, "js.value.as_string", [digits], result)];
}

/** V8's message where the primitive `value` of `kind` converts to no BigInt. */
const cannotConvert =
  (b: RealmConstructionBuilders, instr: IrInstr, value: IrValueId, kind: CarrierKind): Arm =>
  (message) => {
    const text = b.fresh();
    return [...b.stringOf(instr, value, text, [kind]), ...b.framed("Cannot convert ", text, " to a BigInt", message)];
  };

/** StringToBigInt of the string `value`: the realm's exact carrier, or the SyntaxError V8 throws. */
function fromString(b: RealmConstructionBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [parsed, invalid] = [b.fresh(), b.fresh()];
  const syntaxError: Arm = (r) => syntaxErrorAnswer(b, instr, cannotConvert(b, instr, value, "string"), r);
  return [
    realmCall("js.object.bigint-from-string", [value], parsed),
    { kind: "unary", op: "ref.is_null", rand: parsed, result: invalid, resultType: BOOLEAN },
    b.branch(invalid, syntaxError, (r) => [carried(parsed, r)], result, CARRIER),
  ];
}

/**
 * (#8335) `BIGINT_LITERAL_HELPER`'s expansion (`bigint-literal.ts`). A literal's digits always parse, so the
 * SyntaxError arm of {@link fromString} has no caller here.
 */
export function bigintLiteral(b: ChainBuilders, instr: Call): IrInstr[] {
  b.kinds.learn(instr.result!, ["bigint"]);
  return [realmCall("js.object.bigint-from-string", [instr.args[0]!], instr.result!)];
}

/**
 * (#8378) `NUMBER_REPRESENTATION_HELPER`'s expansion: the carrier `v` in a place the compiler represents as an f64,
 * where the source converts nothing. A BigInt there is the run-time abort, never ToNumber's TypeError.
 */
export function numberRepresentation(b: FunctionMethodBuilders, instr: Call): IrInstr[] {
  const [value, result] = [instr.args[0]!, instr.result!];
  const ofBigInt: Arm = (r) => [...b.abort(instr, BIGINT_ABORT.represented, b.fresh()), numberConst(NaN, r)];
  return choose(b, b.holds(instr, value, BIGINT), ofBigInt, (r) => b.toNumber(instr, value, r), result, F64);
}

/** NumberToBigInt (§21.2.1.1.1) of the number or Boolean `value` of `kind`. */
function fromNumber(
  b: RealmConstructionBuilders,
  instr: IrInstr,
  value: IrValueId,
  kind: CarrierKind,
  result: IrValueId,
): IrInstr[] {
  const [x, floor, whole, magnitude, max, finite, integral] = Array.from({ length: 7 }, b.fresh);
  const rangeError: Arm = (r) =>
    rangeErrorAnswer(
      b,
      instr,
      (message) => {
        const [number, text] = [b.fresh(), b.fresh()];
        b.kinds.learn(number, [kind]);
        return [
          carried(value, number),
          ...b.stringOf(instr, number, text),
          ...b.framed("The number ", text, " cannot be converted to a BigInt because it is not an integer", message),
        ];
      },
      r,
    );
  // The narrow carrier holds [-2^63, 2^63).
  const convert: Arm = (r) => {
    const [low, high, atLeast, below, narrow] = Array.from({ length: 5 }, b.fresh);
    return [
      numberConst(-(2 ** 63), low),
      numberConst(2 ** 63, high),
      booleanOf("f64.le", low, x, atLeast),
      booleanOf("f64.lt", x, high, below),
      booleanOf("i32.and", atLeast, below, narrow),
      b.branch(
        narrow,
        (s) => [realmCall("js.object.bigint-from-number", [x], s)],
        (s) => b.abort(instr, BIGINT_ABORT.wide, s),
        r,
        CARRIER,
      ),
    ];
  };
  return [
    b.intrinsic(instr, "js.number.unbox", [value], x),
    { kind: "unary", op: "f64.floor", rand: x, result: floor, resultType: F64 },
    booleanOf("f64.eq", x, floor, whole),
    { kind: "unary", op: "f64.abs", rand: x, result: magnitude, resultType: F64 },
    numberConst(Number.MAX_VALUE, max),
    booleanOf("f64.le", magnitude, max, finite),
    booleanOf("i32.and", whole, finite, integral),
    b.branch(integral, convert, rangeError, result, CARRIER),
  ];
}

/** `new BigInt(v)` (the TypeError) or `BigInt(v)` of the realm's `BigInt`, into the instruction's result. */
export function dynamicBigIntConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  return instr.kind === "dyn.construct"
    ? typeErrorAnswer(b, instr, "BigInt is not a constructor", instr.result!)
    : bigintOf(b, instr, args[0], instr.result!);
}

/**
 * `BigInt(value)` (absent: `undefined`) into `result`: the site's own call, or (through a value) the built-in
 * caller's (`dynamic-prototype-methods.ts`). ToBigInt (§7.1.13, `numbers: "reject"`) differs in one kind: a number is
 * its TypeError.
 */
export function bigintOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
  numbers: "convert" | "reject" = "convert",
): IrInstr[] {
  if (value === undefined) return typeErrorAnswer(b, instr, "Cannot convert undefined to a BigInt", result);
  b.kinds.learn(result, ["bigint"]);
  // Hint `order` is hint `number` with a function's source text, which no BigInt parses from, for ToNumber's NaN.
  const { instrs, values } = namesUnheldSymbol(b.program.objects)
    ? { instrs: [], values: [value] }
    : b.primitivesOf(instr, [value], "order");
  const primitive = values[0]!;
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "string") return fromString(b, instr, primitive, r);
    if (kind === "number" && numbers === "reject")
      return typeErrorAnswer(b, instr, cannotConvert(b, instr, primitive, kind), r);
    if (kind === "number" || kind === "boolean") return fromNumber(b, instr, primitive, kind, r);
    if (kind === "bigint") return [carried(primitive, r)];
    if (ADD_ROLE[kind] === "to-primitive") return b.abort(instr, BIGINT_ABORT.object, r);
    return typeErrorAnswer(b, instr, `Cannot convert ${kind} to a BigInt`, r);
  };
  return [...instrs, ...b.kindChain(instr, primitive, result, arm, b.kinds.kindsOf(primitive), CARRIER)];
}

/**
 * (#7732) BigInt.prototype's `valueOf` / `toString` called on `receiver` (of `kinds`): thisBigIntValue (a BigInt is
 * itself, any other value the TypeError: no BigInt object exists on this path), then the value or its format in the
 * call's radix (absent: 10), classified as Number.prototype.toString classifies its own (`radixToString`).
 */
export function bigintMethodAnswer(
  b: ChainBuilders,
  instr: IrInstr,
  name: "toString" | "valueOf",
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  radix: RadixArgument | undefined,
): Arm {
  const formatted = (formatRadix: RadixArgument): Arm => {
    if (typeof formatRadix !== "number") return (r) => [format(receiver, formatRadix.value, r)];
    return (r) => {
      const held = b.fresh();
      return [numberConst(formatRadix, held), format(receiver, held, r)];
    };
  };
  const text = radixToString(b, instr, radix ?? 10, "BigInt.prototype.toString", formatted(10), formatted);
  return (result) =>
    b.answeringProxies.kindChain(
      instr,
      receiver,
      result,
      (kind, r) =>
        kind !== "bigint"
          ? typeErrorAnswer(b, instr, `BigInt.prototype.${name} requires that 'this' be a BigInt`, r)
          : name === "valueOf"
            ? [carried(receiver, r)]
            : text(r),
      kinds,
      CARRIER,
    );
}
