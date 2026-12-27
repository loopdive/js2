// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  NUMBER_FORMAT_MODE,
  type NativeNumberDecimalFormatMethod,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, rangeErrorAnswer, realmCall, typeErrorThen, wrapperKindChain } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import { PREPARED_NUMBER_TO_STRING } from "./number-to-string-target.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

const f64Constant = (value: number, result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value },
  result,
  resultType: F64,
});

/** ThisNumberValue and argument coercion after the realm has identified the actual method. */
export function numberDecimalFormat(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: NativeNumberDecimalFormatMethod | "toLocaleString",
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const realm = { ...b, carrier: CARRIER };
  const failBrand = (r: IrValueId) =>
    typeErrorThen(realm, `Number.prototype.${method} requires that 'this' be a Number`, f64Constant(0, r));
  const readNumber = (r: IrValueId): IrInstr[] => [b.intrinsic(instr, "js.number.unbox", [receiver], r)];
  const readWrapper = (r: IrValueId): IrInstr[] =>
    wrapperKindChain(
      b,
      instr,
      receiver,
      (kind, data, s) => (kind === "number" ? [b.intrinsic(instr, "js.number.unbox", [data], s)] : failBrand(s)),
      r,
      F64,
    );
  const holdsNumber = b.holds(instr, receiver, ["number"]);
  const number = b.fresh();
  // Join only the checked numeric payload. Coercion and formatting each
  // have one continuation, independent of how the receiver stored its value.
  const read =
    holdsNumber.known === true
      ? readNumber(number)
      : holdsNumber.known === false
        ? readWrapper(number)
        : [...holdsNumber.instrs, b.branch(holdsNumber.cond, readNumber, readWrapper, number, F64)];
  return [...read, ...formatDigits(b, call, method, number, result)];
}

/**
 * How each method formats: its argument's interval (§21.1.3.3 step 5 / .5 step 4 / .6 step 6), how many digits past
 * the argument the exact formatter counts, whether a non-finite value answers its text before the range test, and what
 * an absent argument means.
 */
interface NumberFormat {
  readonly lower: number;
  readonly extra: number;
  readonly finiteFirst: boolean;
  /** `zero`: ToIntegerOrInfinity(undefined) is 0. `decimal`: ToString's text. `shortest`: ToString's digits in exponential notation. */
  readonly absent: "zero" | "decimal" | "shortest";
}

const FORMAT: Readonly<Record<NativeNumberDecimalFormatMethod, NumberFormat>> = {
  // toFixed renders below 1e21 and tests the range first.
  toFixed: { lower: 0, extra: 0, finiteFirst: false, absent: "zero" },
  toPrecision: { lower: 1, extra: 0, finiteFirst: true, absent: "decimal" },
  // f fraction digits are f + 1 significant ones.
  toExponential: { lower: 0, extra: 1, finiteFirst: true, absent: "shortest" },
};

/** The locale `toLocaleString` writes for, which a call may name. */
const LOCALE = "en-US";

/**
 * (#9242) The number whose ToString is `decimal` in {@link LOCALE}'s default format, for the method of `owner`: `value` is
 * that number, or for a BigInt its sign. Another locale, or options, are the run-time abort by name.
 */
export function localeText(
  b: ObjectStaticBuilders,
  { instr, args }: Pick<BuiltinCall, "instr" | "args">,
  owner: "Number" | "BigInt",
  value: IrValueId,
  decimal: Arm,
  result: IrValueId,
): IrInstr[] {
  const [locales, options] = args;
  const abort: Arm = (r) => b.abort(instr, `${owner}.prototype.toLocaleString with a locale or options`, r);
  const format: Arm = (r) => {
    const text = b.fresh();
    return [...decimal(text), realmCall("js.object.number-locale-text", [text, value], r)];
  };
  const ifAbsent =
    (argument: IrValueId | undefined, then: Arm, otherwise: Arm): Arm =>
    (r) => {
      if (argument === undefined) return then(r);
      const absent = b.holds(instr, argument, ["undefined"]);
      if (absent.known !== undefined) return (absent.known ? then : otherwise)(r);
      return [...absent.instrs, b.branch(absent.cond, then, otherwise, r, CARRIER)];
    };
  const withoutOptions = ifAbsent(options, format, abort);
  const ifNamed: Arm = (r) => {
    const { key, instrs } = namedKey(b, LOCALE);
    const same = b.fresh();
    const compare = b.intrinsic(instr, "js.value.strict_eq", [locales!, key], same);
    return [...instrs, compare, b.branch(same, withoutOptions, abort, r, CARRIER)];
  };
  return ifAbsent(locales, withoutOptions, ifNamed)(result);
}

function formatDigits(
  b: ObjectStaticBuilders,
  { instr, args }: BuiltinCall,
  method: NativeNumberDecimalFormatMethod | "toLocaleString",
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const decimal: Arm = (r) => {
    const text = b.fresh();
    return [
      { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [value], result: text, resultType: STRING },
      carried(text, r),
    ];
  };
  if (method === "toLocaleString") return localeText(b, { instr, args }, "Number", value, decimal, result);
  const { lower, extra, finiteFirst, absent } = FORMAT[method];
  const argument = args[0];
  const exactOrDecimal =
    (exact: Arm): Arm =>
    (s) => {
      const [abs, limit, below] = Array.from({ length: 3 }, b.fresh);
      return [
        { kind: "unary", op: "f64.abs", rand: value, result: abs, resultType: F64 },
        f64Constant(finiteFirst ? Infinity : 1e21, limit),
        { kind: "binary", op: "f64.lt", lhs: abs, rhs: limit, result: below, resultType: BOOLEAN },
        b.branch(below, exact, decimal, s, CARRIER),
      ];
    };

  const withArgument: Arm = (r) => {
    const [input, digits, number, past, counted, mode] = Array.from({ length: 6 }, b.fresh);
    const render: Arm = (s) => [
      { kind: "unary", op: "f64.convert_i32_s", rand: digits, result: number, resultType: F64 },
      f64Constant(extra, past),
      { kind: "binary", op: "f64.add", lhs: number, rhs: past, result: counted, resultType: F64 },
      f64Constant(NUMBER_FORMAT_MODE[method], mode),
      realmCall("js.object.number-format-exact", [value, counted, mode], s),
    ];
    const rangeChecked =
      (valid: Arm): Arm =>
      (s) => {
        const [low, shifted, span, range] = Array.from({ length: 4 }, b.fresh);
        return [
          // Test an unsigned interval, with the lower endpoint moved to 0.
          { kind: "const", value: { kind: "i32", value: lower }, result: low, resultType: I32 },
          { kind: "binary", op: "i32.sub", lhs: digits, rhs: low, result: shifted, resultType: I32 },
          { kind: "const", value: { kind: "i32", value: 100 - lower }, result: span, resultType: I32 },
          { kind: "binary", op: "i32.le_u", lhs: shifted, rhs: span, result: range, resultType: BOOLEAN },
          b.branch(
            range,
            valid,
            (t) => rangeErrorAnswer(b, instr, `${method}() argument must be between ${lower} and 100`, t),
            s,
            CARRIER,
          ),
        ];
      };
    return [
      ...(argument === undefined ? [f64Constant(0, input)] : b.toNumber(instr, argument, input)),
      // Saturation maps NaN to zero and infinities outside either allowed range.
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: input, result: digits, resultType: I32 },
      ...(finiteFirst ? exactOrDecimal(rangeChecked(render)) : rangeChecked(exactOrDecimal(render)))(r),
    ];
  };
  if (absent === "zero") return withArgument(result);
  const shortest: Arm = (r) => {
    const text = b.fresh();
    return [...decimal(text), realmCall("js.object.number-exponential-shortest", [text], r)];
  };
  const withoutArgument = absent === "decimal" ? decimal : exactOrDecimal(shortest);
  if (argument === undefined) return withoutArgument(result);
  const missing = b.holds(instr, argument, ["undefined"]);
  if (missing.known === true) return withoutArgument(result);
  if (missing.known === false) return withArgument(result);
  return [...missing.instrs, b.branch(missing.cond, withoutArgument, withArgument, result, CARRIER)];
}
