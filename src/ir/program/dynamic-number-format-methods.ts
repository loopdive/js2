// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  NUMBER_FORMAT_MODE,
  type NativeNumberDecimalFormatMethod,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall, typeErrorThen, wrapperKindChain } from "./dynamic-realm-calls.js";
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
 * The digits of each method's argument: its interval (§21.1.3.3 step 5 / .5 step 4 / .6 step 6), how many digits past
 * it the exact formatter counts.
 */
const DIGITS: Readonly<Record<NativeNumberDecimalFormatMethod, { readonly lower: number; readonly extra: number }>> = {
  toFixed: { lower: 0, extra: 0 },
  toPrecision: { lower: 1, extra: 0 },
  // f fraction digits are f + 1 significant ones.
  toExponential: { lower: 0, extra: 1 },
};

function formatDigits(
  b: ObjectStaticBuilders,
  { instr, args }: BuiltinCall,
  method: NativeNumberDecimalFormatMethod | "toLocaleString",
  number: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const decimal: Arm = (r) => {
    const text = b.fresh();
    return [
      { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [number], result: text, resultType: STRING },
      carried(text, r),
    ];
  };
  // The standalone realm has no Intl. Its locale-independent number rendering uses the ordinary decimal text.
  if (method === "toLocaleString") return decimal(result);
  const { lower, extra } = DIGITS[method];
  const argument = args[0];
  // toFixed renders below 1e21 and tests the range first; the other two answer a non-finite value's text first.
  const finiteFirst = method !== "toFixed";
  const exactOrDecimal =
    (exact: Arm): Arm =>
    (s) => {
      const [abs, limit, below] = Array.from({ length: 3 }, b.fresh);
      return [
        { kind: "unary", op: "f64.abs", rand: number, result: abs, resultType: F64 },
        f64Constant(finiteFirst ? Infinity : 1e21, limit),
        { kind: "binary", op: "f64.lt", lhs: abs, rhs: limit, result: below, resultType: BOOLEAN },
        b.branch(below, exact, decimal, s, CARRIER),
      ];
    };

  const withArgument: Arm = (r) => {
    const [input, digits, past, counted, mode] = Array.from({ length: 5 }, b.fresh);
    const render: Arm = (s) => [
      { kind: "const", value: { kind: "i32", value: extra }, result: past, resultType: I32 },
      { kind: "binary", op: "i32.add", lhs: digits, rhs: past, result: counted, resultType: I32 },
      { kind: "const", value: { kind: "i32", value: NUMBER_FORMAT_MODE[method] }, result: mode, resultType: I32 },
      realmCall("js.object.number-format-exact", [number, counted, mode], s),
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
  if (method === "toFixed") return withArgument(result);
  // An absent precision is ToString's text; an absent fraction count is ToString's shortest digits, which the exact
  // formatter does not produce.
  const absent: Arm =
    method === "toPrecision"
      ? decimal
      : exactOrDecimal((r) => b.abort(instr, "Number.prototype.toExponential without fractionDigits", r));
  if (argument === undefined) return absent(result);
  const missing = b.holds(instr, argument, ["undefined"]);
  if (missing.known === true) return absent(result);
  if (missing.known === false) return withArgument(result);
  return [...missing.instrs, b.branch(missing.cond, absent, withArgument, result, CARRIER)];
}
