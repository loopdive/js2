// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The same operations from complexobject.c in the evaluator and in the emitted program. */
import { COMPLEX_ARITHMETIC } from "../../../stdlib/generated/python-complex.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { calledLater, compared } from "./scalars.js";
import { KERNELS } from "./residual.js";
import {
  bool,
  complex,
  component,
  float,
  int,
  isComplex,
  isNumber,
  type PythonComplex,
  type Scalar,
  str,
  typeName,
  type Value,
} from "./values.js";

const operations = new Map([
  ["+", "add"],
  ["-", "sub"],
  ["*", "mul"],
  ["/", "div"],
  ["**", "pow"],
  ["abs", "abs"],
]);
const prefix = "complex_";
export const isComplexKernel = (name: string) => name.startsWith(prefix);
export const COMPLEX_DECLARATIONS = [
  ...[...operations.values()].map(
    (name) => "int __cpython_" + prefix + name + "(int l,int r,double x,double y,double u,double v);",
  ),
  "double __cpython_" + prefix + "real(void);",
  "double __cpython_" + prefix + "imag(void);",
].join("\n");

interface Arithmetic {
  calculate(op: number, leftReal: number, rightReal: number, x: number, y: number, u: number, v: number): number;
  real(): number;
  imag(): number;
}
let kernel: Arithmetic | undefined;
function arithmetic(): Arithmetic {
  if (!kernel) {
    const bytes = Uint8Array.from(atob(COMPLEX_ARITHMETIC), (c) => c.charCodeAt(0));
    kernel = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as unknown as Arithmetic;
  }
  return kernel;
}

/** Never round a wide integer before testing equality. */
export function complexComparison(
  run: Evaluator,
  a: PythonComplex,
  b: Value,
  negate: boolean,
  at: Node,
): Scalar | undefined {
  if (b.kind === "wide" && !fitsFloat(b.value)) return bool(negate);
  const pair = asPair(run, b, at);
  if (!pair) return undefined;
  if (a.kind === "complex" && pair.kind === "complex")
    return bool((a.real === pair.real && a.imag === pair.imag) !== negate);
  const { residual: r } = run;
  const check = (part: "real" | "imag") =>
    compared(r, negate ? "!=" : "==", component(a, part), component(pair, part))!;
  const x = check("real"),
    y = check("imag");
  if (x.kind === "bool") return x.value === negate ? y : x;
  if (y.kind === "bool") return y.value === negate ? x : y;
  return r.hold("bool", r.make({ kind: negate ? "or" : "and", left: r.of(x), right: r.of(y) }));
}

function fitsFloat(n: bigint): boolean {
  const x = Number(n);
  return Number.isFinite(x) && BigInt(x) === n;
}

export function asPair(run: Evaluator, value: Value, at: Node): PythonComplex | undefined {
  if (isComplex(value)) return value;
  if (value.kind === "wide") {
    const n = Number(value.value);
    if (!Number.isFinite(n)) return raise("OverflowError", "int too large to convert to float", at);
    return complex(n, 0);
  }
  if (!isNumber(value)) return undefined;
  if (value.kind !== "dynamic") return complex(Number(value.value), 0);
  const real = value.type === "float" ? value : calledLater(run.residual, "float", "float", [value]);
  return { kind: "later complex", real, imag: float(0) };
}

export function complexAbs(run: Evaluator, z: PythonComplex, at: Node): Scalar {
  return component(calculate(run, "abs", z, complex(0, 0), false, false, at), "real");
}

export function complexOperation(
  run: Evaluator,
  op: string,
  left: Value,
  right: Value,
  at: Node,
): PythonComplex | undefined {
  const a = asPair(run, left, at),
    b = asPair(run, right, at);
  if (!a || !b) return undefined;
  if (!operations.has(op))
    return raise(
      "TypeError",
      `unsupported operand type(s) for ${op}: '${typeName(left)}' and '${typeName(right)}'`,
      at,
    );
  return calculate(run, op, a, b, !isComplex(left), !isComplex(right), at);
}

function calculate(
  run: Evaluator,
  op: string,
  a: PythonComplex,
  b: PythonComplex,
  leftReal: boolean,
  rightReal: boolean,
  at: Node,
): PythonComplex {
  const domain = op === "**" ? "zero to a negative or complex power" : "complex division by zero";
  const overflow = op === "**" ? "complex exponentiation" : "absolute value too large";
  const l = Number(leftReal),
    r = Number(rightReal);
  if (a.kind === "complex" && b.kind === "complex") {
    const ops = arithmetic();
    const error = ops.calculate(
      (op === "**" ? "^" : op === "abs" ? "|" : op).charCodeAt(0),
      l,
      r,
      a.real,
      a.imag,
      b.real,
      b.imag,
    );
    if (error === 1) return raise("ZeroDivisionError", domain, at);
    if (error === 2) return raise("OverflowError", overflow, at);
    return complex(ops.real(), ops.imag());
  }
  // The result slot belongs to this module. Read it before another operation can overwrite it.
  const { residual } = run;
  const call = (name: string, args: Scalar[] = []) =>
    residual.callIn(
      KERNELS,
      prefix + name,
      args.map((arg) => residual.of(arg)),
    );
  const args = [int(l), int(r), component(a, "real"), component(a, "imag"), component(b, "real"), component(b, "imag")];
  const status = residual.hold("int", call(operations.get(op)!, args));
  if (op === "/" || op === "**")
    run.assert(compared(residual, "!=", status, int(1))!, "ZeroDivisionError", str(domain), at);
  if (op === "abs" || op === "**")
    run.assert(compared(residual, "!=", status, int(2))!, "OverflowError", str(overflow), at);
  return {
    kind: "later complex",
    real: residual.hold("float", call("real")),
    imag: op === "abs" ? float(0) : residual.hold("float", call("imag")),
  };
}
