// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7732) The BigInt family on the dynamic-value legalization: `BigInt(v)` (§21.2.1.1), thisBigIntValue's two methods
 * (§21.2.3.3, §21.2.3.4) and a BigInt's ToString. A BigInt's carrier is the realm's canonical narrow or wide one
 * (`native-bigint.ts`); its parse and format are the realm's exact rows (`js.object.bigint-from-string`,
 * `js.object.bigint-to-string`).
 *
 * `BigInt(v)` takes `v` by its kind: a string is StringToBigInt (a SyntaxError where the realm answers null), a number
 * or a Boolean NumberToBigInt (a RangeError for a non-integral one; a Boolean is 0 or 1), a BigInt itself, `undefined`
 * and `null` the TypeError. An object's ToPrimitive(v, number) is not wired, and an integral number beyond the narrow
 * carrier has no exact producer: both are the run-time abort. `new BigInt(v)` is the TypeError (step 1).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmConstructorId, realmMethodId } from "./builtin-prototype-keys.js";
import { rangeErrorOf, realmCall, realmErrorThen, typeErrorThen } from "./dynamic-realm-calls.js";
import type { RealmConstruction, RealmConstructionBuilders } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { MEMBER_ACCESS_ARM, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import type { RadixArgument } from "./number-to-string-radix.js";

import type { Arm } from "./dynamic-value-chains.js";

/** (#7486) The reasons of the BigInt run-time aborts. */
export const BIGINT_ABORT = {
  sum: "numeric + of a BigInt: BigInt::add and the mixed-type TypeError are not implemented (#7526)",
  toNumber: "ToNumber or ToNumeric of a BigInt: BigInt arithmetic and comparison are not implemented (#7526)",
  object: "BigInt(v) of an object: ToPrimitive(v, number) is not implemented",
  wide: "BigInt(v) of an integral number beyond the narrow carrier (|v| >= 2^63)",
  radix: "BigInt.prototype.toString with a run-time radix that is no number",
} as const;

const RADIX_MESSAGE = "toString() radix must be between 2 and 36";
const SYNTAX_ERROR = realmConstructorId("SyntaxError")!;

const f64 = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result,
  resultType: F64,
});
const test = (op: "f64.eq" | "f64.le" | "f64.lt" | "i32.and", lhs: IrValueId, rhs: IrValueId, result: IrValueId) =>
  ({ kind: "binary", op, lhs, rhs, result, resultType: BOOLEAN }) as const satisfies IrInstr;
const errors = (b: ChainBuilders) => ({ carrier: CARRIER, fresh: b.fresh, text: b.text });
const unread = (b: ChainBuilders, instr: IrInstr, result: IrValueId) =>
  b.intrinsic(instr, "js.value.undefined", [], result);

/** The concatenation `before + value + after` of the native string `value` into `result`. */
function message(b: ChainBuilders, before: string, value: IrValueId, after: string, result: IrValueId): IrInstr[] {
  const [open, named, close] = [b.fresh(), b.fresh(), b.fresh()];
  return [b.text(before, open), b.concat(open, value, named), b.text(after, close), b.concat(named, close, result)];
}

/** The exact format of the BigInt `value` in the f64 radix `radix` (2–36), a carrier, into `result`. */
const format = (value: IrValueId, radix: IrValueId, result: IrValueId): IrInstr =>
  realmCall("js.object.bigint-to-string", [value, radix], result);

/** (#7732) ToString of the BigInt `value`: its exact radix-10 format, a native string, into `result`. */
export function bigintText(b: ChainBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [ten, text] = [b.fresh(), b.fresh()];
  return [f64(10, ten), format(value, ten, text), b.intrinsic(instr, "js.value.as_string", [text], result)];
}

/** StringToBigInt of the string `value`: the realm's exact carrier, or the SyntaxError V8 throws. */
function fromString(b: RealmConstructionBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [parsed, invalid] = [b.fresh(), b.fresh()];
  const syntaxError: Arm = (r) => {
    const [text, quoted, carriedText, error] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      b.intrinsic(instr, "js.value.as_string", [value], text),
      ...message(b, "Cannot convert ", text, " to a BigInt", quoted),
      carried(quoted, carriedText),
      ...b.selectorCall("js.object.create-error", [carriedText], SYNTAX_ERROR.selector, error),
      { kind: "throw", value: error, result: null, resultType: null },
      unread(b, instr, r),
    ];
  };
  return [
    realmCall("js.object.bigint-from-string", [value], parsed),
    { kind: "unary", op: "ref.is_null", rand: parsed, result: invalid, resultType: BOOLEAN },
    b.branch(invalid, syntaxError, (r) => [carried(parsed, r)], result, CARRIER),
  ];
}

/** NumberToBigInt (§21.2.1.1.1) of the number or Boolean `value` of `kind`. */
function fromNumber(
  b: RealmConstructionBuilders,
  instr: IrInstr,
  value: IrValueId,
  kind: CarrierKind,
  result: IrValueId,
): IrInstr[] {
  const [x, floor, whole, magnitude, max, finite, integral, bound, narrow] = Array.from({ length: 9 }, b.fresh);
  const rangeError: Arm = (r) => {
    const [number, text, quoted] = [b.fresh(), b.fresh(), b.fresh()];
    b.kinds.learn(number, [kind]);
    return [
      carried(value, number),
      ...b.stringOf(instr, number, text),
      ...message(b, "The number ", text, " cannot be converted to a BigInt because it is not an integer", quoted),
      ...rangeErrorOf(errors(b), quoted),
      unread(b, instr, r),
    ];
  };
  const convert: Arm = (r) => [
    f64(2 ** 63, bound),
    test("f64.lt", magnitude, bound, narrow),
    b.branch(
      narrow,
      (s) => [realmCall("js.object.bigint-from-number", [x], s)],
      (s) => b.abort(instr, BIGINT_ABORT.wide, s),
      r,
      CARRIER,
    ),
  ];
  return [
    b.intrinsic(instr, "js.number.unbox", [value], x),
    { kind: "unary", op: "f64.floor", rand: x, result: floor, resultType: F64 },
    test("f64.eq", x, floor, whole),
    { kind: "unary", op: "f64.abs", rand: x, result: magnitude, resultType: F64 },
    f64(Number.MAX_VALUE, max),
    test("f64.le", magnitude, max, finite),
    test("i32.and", whole, finite, integral),
    b.branch(integral, convert, rangeError, result, CARRIER),
  ];
}

/** `BigInt(v)` / `new BigInt(v)` of the realm's `BigInt`, into the instruction's result. */
export function dynamicBigIntConstruction(
  b: RealmConstructionBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const value = args[0];
  if (instr.kind === "dyn.construct" || value === undefined)
    return typeErrorThen(
      errors(b),
      value === undefined ? "Cannot convert undefined to a BigInt" : "BigInt is not a constructor",
      unread(b, instr, result),
    );
  b.kinds.learn(result, ["bigint"]);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "string") return fromString(b, instr, value, r);
    if (kind === "number" || kind === "boolean") return fromNumber(b, instr, value, kind, r);
    if (kind === "bigint") return [carried(value, r)];
    if (MEMBER_ACCESS_ARM[kind] === "type-error")
      return typeErrorThen(errors(b), `Cannot convert ${kind} to a BigInt`, unread(b, instr, r));
    return b.abort(instr, BIGINT_ABORT.object, r);
  };
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}

/** BigInt.prototype.toString's answer for the BigInt `value` and the call's `radix` (absent: 10). */
function toStringRadix(
  b: ChainBuilders,
  instr: IrInstr,
  value: IrValueId,
  radix: RadixArgument | undefined,
  result: IrValueId,
): IrInstr[] {
  const rangeError: Arm = (r) =>
    realmErrorThen(errors(b), "js.object.create-range-error", RADIX_MESSAGE, unread(b, instr, r));
  const constant = (n: number): Arm => {
    const radixMV = Math.trunc(n);
    if (!(radixMV >= 2 && radixMV <= 36)) return rangeError;
    return (r) => {
      const held = b.fresh();
      return [f64(radixMV, held), format(value, held, r)];
    };
  };
  if (radix === undefined || typeof radix === "number") return constant(radix ?? 10)(result);
  const number: Arm = (r) => {
    const [x, low, high, atLeast, below, ranged] = Array.from({ length: 6 }, b.fresh);
    return [
      b.intrinsic(instr, "js.number.unbox", [radix.value], x),
      f64(2, low),
      f64(37, high),
      test("f64.le", low, x, atLeast),
      test("f64.lt", x, high, below),
      test("i32.and", atLeast, below, ranged),
      b.branch(ranged, (s) => [format(value, x, s)], rangeError, r, CARRIER),
    ];
  };
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    kind === "undefined" ? constant(10)(r) : kind === "number" ? number(r) : b.abort(instr, BIGINT_ABORT.radix, r);
  return b.kindChain(instr, radix.value, result, arm, b.kinds.kindsOf(radix.value), CARRIER);
}

/** (#7732) The catalog id of BigInt.prototype's native method `name`. */
export const bigintMethodId = (name: "toString" | "valueOf"): string => realmMethodId("BigInt.prototype", name);

/**
 * (#7732) BigInt.prototype's `valueOf` / `toString` called on `receiver` (of `kinds`): thisBigIntValue (a BigInt is
 * itself, any other value the TypeError: no BigInt object exists on this path), then the value or its format.
 */
export function bigintMethodAnswer(
  b: ChainBuilders,
  instr: IrInstr,
  name: "toString" | "valueOf",
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  radix: RadixArgument | undefined,
): Arm {
  return (result) =>
    b.kindChain(
      instr,
      receiver,
      result,
      (kind, r) =>
        kind !== "bigint"
          ? typeErrorThen(errors(b), `BigInt.prototype.${name} requires that 'this' be a BigInt`, unread(b, instr, r))
          : name === "valueOf"
            ? [carried(receiver, r)]
            : toStringRadix(b, instr, receiver, radix, r),
      kinds,
      CARRIER,
    );
}
