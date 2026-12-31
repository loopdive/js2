// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Operand and result types of the scalar numeric instructions and of those that compute lanes, read from the spelling the
// specification gives them: `t.verb` works on `t`, a comparison answers in i32, and `t.verb_from…` converts `from` to `t`.

import type { ValType } from "../model/instructions.js";

type Scalar = "i32" | "i64" | "f32" | "f64";
type Operand = Scalar | "v128";
export interface NumericSignature {
  readonly params: readonly ValType[];
  readonly result: ValType;
}

const CONVERSION =
  /^(i32|i64|f32|f64)\.(?:convert|trunc|trunc_sat|extend|wrap|reinterpret|demote|promote)_(i32|i64|f32|f64)(?:_[su])?$/;
const UNARY = /^(i32|i64|f32|f64)\.(?:clz|ctz|popcnt|sqrt|abs|neg|floor|ceil|trunc|nearest)$/;
const COMPARISON = /^(i32|i64|f32|f64)\.(?:eq|ne|lt|le|gt|ge)(?:_[su])?$/;
const BINARY = /^(i32|i64|f32|f64)\.(?:add|sub|mul|div|rem|and|or|xor|shl|shr|rotl|rotr|min|max|copysign)(?:_[su])?$/;
const LANES = /^f64x2\.(?:add|sub|mul|div)$/;
const I32: ValType = { kind: "i32" };
const LOAD = /^(i32|i64|f32|f64)\.load/;
const STORE = /^(i32|i64|f32|f64)\.store/;
const known = new Map<string, NumericSignature | undefined>();

function read(op: string): NumericSignature | undefined {
  const signature = (params: readonly string[], result: string): NumericSignature => ({
    params: params.map((kind) => ({ kind: kind as Operand })),
    result: { kind: result as Operand },
  });
  let match = CONVERSION.exec(op);
  if (match) return signature([match[2]!], match[1]!);
  if (op === "i32.eqz" || op === "i64.eqz") return signature([op.slice(0, 3)], "i32");
  if ((match = UNARY.exec(op))) return signature([match[1]!], match[1]!);
  if ((match = COMPARISON.exec(op))) return signature([match[1]!, match[1]!], "i32");
  if ((match = BINARY.exec(op))) return signature([match[1]!, match[1]!], match[1]!);
  if (op === "f64x2.splat") return signature(["f64"], "v128");
  if (LANES.test(op)) return signature(["v128", "v128"], "v128");
  return undefined;
}

const SCALARS: ReadonlySet<string> = new Set<Scalar>(["i32", "i64", "f32", "f64"]);
/** Whether a value of `type` is a plain number, which cannot refer to an object. */
export const isScalar = ({ kind }: ValType): boolean => SCALARS.has(kind);

/** Whether a field or an element of `type` takes less room than the i32 it is read as. */
export const isPacked = ({ kind }: ValType): boolean => kind === "i8" || kind === "i16";

/** The signature of a numeric instruction, or `undefined` for any other instruction. */
export function numericSignature(op: string): NumericSignature | undefined {
  if (!known.has(op)) known.set(op, read(op));
  return known.get(op);
}

/** The operands and the result of an instruction on memory, or `undefined` for any other instruction. */
export function memorySignature(
  op: string,
): { readonly params: readonly ValType[]; readonly result?: ValType } | undefined {
  const [address, value] = [I32, (LOAD.exec(op) ?? STORE.exec(op))?.[1] as Scalar | undefined];
  if (value)
    return LOAD.test(op) ? { params: [address], result: { kind: value } } : { params: [address, { kind: value }] };
  if (op === "memory.copy" || op === "memory.fill") return { params: [address, address, address] };
  return op === "memory.grow" ? { params: [address], result: I32 } : undefined;
}
