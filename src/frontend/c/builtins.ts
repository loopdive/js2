// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The functions that the C library is written with, and that are instructions of the IR. */
import type { NumberKind } from "../../ir/core/machine-operators.js";
import type { IrUnop, IrValueId } from "../../ir/core/nodes.js";
import type { IntrinsicId } from "../../ir/intrinsics.js";
import type { Code, CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import type { Node } from "./syntax.js";
import { type CType, DOUBLE, FLOAT, INT, pointerTo, SIZE, UNSIGNED, UNSIGNED_LONG_LONG, VOID } from "./types.js";

interface Builtin {
  readonly parameters: readonly CType[];
  readonly returns: CType;
  write(code: Code, operands: readonly IrValueId[]): IrValueId | undefined;
}

const ADDRESS = pointerTo(VOID);
const KINDS = new Map<CType, NumberKind>([
  [FLOAT, "f32"],
  [DOUBLE, "f64"],
  [UNSIGNED, "i32"],
  [UNSIGNED_LONG_LONG, "i64"],
]);

const unary = (operator: IrUnop, from: CType, returns: CType = from): Builtin => ({
  parameters: [from],
  returns,
  write: (code, [value]) => code.unary(operator, value!, KINDS.get(returns)!),
});
const intrinsic = (id: IntrinsicId, count: 1 | 2): Builtin => ({
  parameters: Array.from({ length: count }, () => DOUBLE),
  returns: DOUBLE,
  write: (code, operands) => code.builder.emitIntrinsic(id, operands),
});
const memory = (operation: "copy" | "fill"): Builtin => ({
  parameters: [ADDRESS, operation === "copy" ? ADDRESS : INT, SIZE],
  returns: VOID,
  write: (code, [address, source, length]) => {
    code.builder.emitMemoryBulk(operation, address!, source!, length!);
    return undefined;
  },
});

const FUNCTIONS_OF_ONE = [
  "exp",
  "expm1",
  "log",
  "log1p",
  "log2",
  "log10",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "sinh",
  "cosh",
  "tanh",
  "cbrt",
] as const;

const BUILTINS: ReadonlyMap<string, Builtin> = new Map<string, Builtin>([
  ...FUNCTIONS_OF_ONE.map((name) => [name, intrinsic(`math.${name}`, 1)] as const),
  ["atan2", intrinsic("math.atan2", 2)],
  ["pow", intrinsic("math.pow", 2)],
  ["sqrt", unary("f64.sqrt", DOUBLE)],
  ["sqrtf", unary("f32.sqrt", FLOAT)],
  ["fabs", unary("f64.abs", DOUBLE)],
  ["fabsf", unary("f32.abs", FLOAT)],
  ["floor", unary("f64.floor", DOUBLE)],
  ["ceil", unary("f64.ceil", DOUBLE)],
  ["trunc", unary("f64.trunc", DOUBLE)],
  ["bits", unary("i64.reinterpret_f64", DOUBLE, UNSIGNED_LONG_LONG)],
  ["from_bits", unary("f64.reinterpret_i64", UNSIGNED_LONG_LONG, DOUBLE)],
  ["memory_copy", memory("copy")],
  ["memory_fill", memory("fill")],
  ["memory_grow", { parameters: [SIZE], returns: SIZE, write: (code, [pages]) => code.builder.emitMemoryGrow(pages!) }],
]);
const PREFIX = "__builtin_";

export const builtinOf = (name: string): Builtin | undefined =>
  name.startsWith(PREFIX) ? BUILTINS.get(name.slice(PREFIX.length)) : undefined;

export function writeBuiltin(code: Code, builtin: Builtin, given: readonly CValue[], at: Node): CValue {
  const { parameters, returns } = builtin;
  if (given.length !== parameters.length) refuse(`the function takes ${parameters.length} arguments`, at);
  const operands = given.map((value, index) => code.converted(value, parameters[index]!, at).id);
  return { type: returns, id: builtin.write(code, operands) ?? NOTHING };
}

/** What stands for the value of a `void` function. Nothing reads it. */
export const NOTHING = -1 as IrValueId;
