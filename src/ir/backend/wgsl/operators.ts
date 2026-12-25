// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The IR's operators in WGSL. */
import type { IrValueId } from "../../core/nodes.js";
import type { Declaration } from "./machine.js";
import { type Names, UnsupportedOnGpuError, type WgslType } from "./names.js";

export interface Expression {
  readonly text: string;
  readonly type: WgslType;
  readonly needs?: readonly Declaration[];
}

/** The names of the operators: with `_u` on numbers without a sign, and `js.` for those on bits. */
const SIGNS: Readonly<Record<string, string>> = {
  add: "+",
  sub: "-",
  mul: "*",
  div: "/",
  rem: "%",
  and: "&",
  or: "|",
  bitand: "&",
  bitor: "|",
  bitxor: "^",
  xor: "^",
  shl: "<<",
  shr: ">>",
};
const COMPARISONS: Readonly<Record<string, string>> = { eq: "==", ne: "!=", lt: "<", le: "<=", gt: ">", ge: ">=" };

export function binaryExpression(names: Names, op: string, left: IrValueId, right: IrValueId): Expression {
  const [, prefix, name, order] = /^(\w+)\.([a-z]+)(_[su])?$/.exec(op) ?? [];
  if (prefix === "i64" || !name) throw new UnsupportedOnGpuError(op);
  const float = prefix === "f32" || prefix === "f64";
  const type: WgslType = float ? "f32" : order === "_u" ? "u32" : "i32";
  // Only a NaN differs from itself, and WGSL's comparison need not see that.
  if (float && left === right && (name === "eq" || name === "ne")) {
    const text = `${name === "eq" ? "!" : ""}is_nan(${names.as(left, "f32")})`;
    return { text: `(${text})`, type: "bool", needs: ["isNan"] };
  }
  const comparison = COMPARISONS[name];
  if (comparison) return { text: `(${names.as(left, type)} ${comparison} ${names.as(right, type)})`, type: "bool" };
  const sign = SIGNS[name];
  if (!sign || prefix === "f64") throw new UnsupportedOnGpuError(op);
  const truths = names.typeOf(left) === "bool" && names.typeOf(right) === "bool";
  if (truths && (sign === "&" || sign === "|"))
    return { text: `(${names.as(left, "bool")} ${sign} ${names.as(right, "bool")})`, type: "bool" };
  if (sign === "<<" || sign === ">>")
    return { text: `(${names.as(left, type)} ${sign} (${names.as(right, "u32")} & 31u))`, type };
  return { text: `(${names.as(left, type)} ${sign} ${names.as(right, type)})`, type };
}

const UNARY: Readonly<Record<string, (names: Names, value: IrValueId) => Expression>> = {
  "i32.eqz": (names, value) =>
    names.typeOf(value) === "bool"
      ? { text: `(!${names.as(value, "bool")})`, type: "bool" }
      : { text: `(${names.as(value, "i32")} == 0i)`, type: "bool" },
  "f32.neg": (names, value) => ({ text: `(-${names.as(value, "f32")})`, type: "f32" }),
  "f32.abs": (names, value) => ({ text: `abs(${names.as(value, "f32")})`, type: "f32" }),
  "f32.sqrt": (names, value) => ({ text: `sqrt(${names.as(value, "f32")})`, type: "f32" }),
  "f32.convert_i32_s": (names, value) => ({ text: `f32(${names.as(value, "i32")})`, type: "f32" }),
  "f32.convert_i32_u": (names, value) => ({ text: `f32(${names.as(value, "u32")})`, type: "f32" }),
  "f32.reinterpret_i32": (names, value) => ({ text: names.as(value, "f32"), type: "f32" }),
  "i32.reinterpret_f32": (names, value) => ({ text: names.as(value, "i32"), type: "i32" }),
  // An f32 made wider stays as it is, and WGSL has no other f64, so these are exact.
  "f64.promote_f32": (names, value) => ({ text: names.as(value, "f32"), type: "f32" }),
  "f32.demote_f64": (names, value) => ({ text: names.as(value, "f32"), type: "f32" }),
  "i32.trunc_sat_f64_s": (names, value) => ({
    text: `to_i32(${names.as(value, "f32")})`,
    type: "i32",
    needs: ["isNan", "toInt"],
  }),
  "i32.trunc_sat_f64_u": (names, value) => ({
    text: `to_u32(${names.as(value, "f32")})`,
    type: "u32",
    needs: ["isNan", "toInt"],
  }),
};

export function unaryExpression(names: Names, op: string, value: IrValueId): Expression {
  const write = UNARY[op];
  if (!write) throw new UnsupportedOnGpuError(op);
  return write(names, value);
}
