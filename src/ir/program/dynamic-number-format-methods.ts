// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeNumberDecimalFormatMethod } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { WRAPPER_DATA } from "./builtin-prototype-keys.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeErrorAnswer, realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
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
  const readWrapper = (r: IrValueId): IrInstr[] => {
    const [unused, data] = [b.fresh(), b.fresh()];
    const holdsNumber = b.holds(instr, data, ["number"]);
    return [
      { kind: "const", value: { kind: "null", ty: CARRIER }, result: unused, resultType: CARRIER },
      ...b.selectorCall("js.object.wrapper-data", [receiver, unused], WRAPPER_DATA.slot, data),
      ...holdsNumber.instrs,
      b.branch(holdsNumber.cond, (s) => [b.intrinsic(instr, "js.number.unbox", [data], s)], failBrand, r, F64),
    ];
  };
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

function formatDigits(
  b: ObjectStaticBuilders,
  { instr, args }: BuiltinCall,
  method: NativeNumberDecimalFormatMethod | "toLocaleString",
  number: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const significant = method === "toPrecision";
  const decimal: Arm = (r) => {
    const text = b.fresh();
    return [
      { kind: "call", target: PREPARED_NUMBER_TO_STRING, args: [number], result: text, resultType: STRING },
      carried(text, r),
    ];
  };
  // The standalone realm has no Intl. Its locale-independent number rendering uses the ordinary decimal text.
  if (method === "toLocaleString") return decimal(result);
  const argument = args[0];

  const withArgument: Arm = (r) => {
    const [input, digits, abs, limit, finite, mode] = Array.from({ length: 6 }, b.fresh);
    const render: Arm = (s) => [
      {
        kind: "const",
        value: { kind: "i32", value: Number(significant) },
        result: mode,
        resultType: I32,
      },
      realmCall("js.object.number-format-exact", [number, digits, mode], s),
    ];
    const rangeChecked =
      (valid: Arm): Arm =>
      (s) => {
        const [lower, shifted, limit, range] = Array.from({ length: 4 }, b.fresh);
        return [
          // Test an unsigned interval, with the lower endpoint moved to 0.
          { kind: "const", value: { kind: "i32", value: Number(significant) }, result: lower, resultType: I32 },
          { kind: "binary", op: "i32.sub", lhs: digits, rhs: lower, result: shifted, resultType: I32 },
          { kind: "const", value: { kind: "i32", value: significant ? 99 : 100 }, result: limit, resultType: I32 },
          { kind: "binary", op: "i32.le_u", lhs: shifted, rhs: limit, result: range, resultType: BOOLEAN },
          b.branch(
            range,
            valid,
            (t) => rangeErrorAnswer(b, instr, `${method}() argument must be between ${significant ? 1 : 0} and 100`, t),
            s,
            CARRIER,
          ),
        ];
      };
    const exactFixed: Arm = (s) => [
      f64Constant(1e21, limit),
      { kind: "binary", op: "f64.lt", lhs: abs, rhs: limit, result: finite, resultType: BOOLEAN },
      b.branch(finite, render, decimal, s, CARRIER),
    ];
    const afterCoercion: Arm = significant
      ? (s) => [
          f64Constant(Number.MAX_VALUE, limit),
          { kind: "binary", op: "f64.le", lhs: abs, rhs: limit, result: finite, resultType: BOOLEAN },
          b.branch(finite, rangeChecked(render), decimal, s, CARRIER),
        ]
      : rangeChecked(exactFixed);
    return [
      ...(argument === undefined ? [f64Constant(0, input)] : b.toNumber(instr, argument, input)),
      // Saturation maps NaN to zero and infinities outside either allowed range.
      { kind: "unary", op: "i32.trunc_sat_f64_s", rand: input, result: digits, resultType: I32 },
      { kind: "unary", op: "f64.abs", rand: number, result: abs, resultType: F64 },
      ...afterCoercion(r),
    ];
  };
  if (!significant) return withArgument(result);
  if (argument === undefined) return decimal(result);
  const missing = b.holds(instr, argument, ["undefined"]);
  if (missing.known === true) return decimal(result);
  if (missing.known === false) return withArgument(result);
  return [...missing.instrs, b.branch(missing.cond, decimal, withArgument, result, CARRIER)];
}
