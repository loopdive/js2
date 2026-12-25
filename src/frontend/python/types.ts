// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The static types of Python values and the IR types that carry them. */
import { irVal, irVec, type IrType } from "../../ir/core/types.js";
import { irBool } from "../../ir/numeric/boolean-brand.js";
import { refuse } from "./diagnostics.js";
import type { Expression } from "./syntax.js";

export const F64 = irVal({ kind: "f64" });
export const I32 = irVal({ kind: "i32" });
export const EXTERNREF = irVal({ kind: "externref" });
export const STRING: IrType = { kind: "string" };

/** An `int` is an `f64` without a fraction, as exact as Python's own up to `MAX_INT` (`numbers.ts`). */
const IR_TYPES = {
  int: F64,
  float: F64,
  bool: irBool(),
  str: STRING,
  "list[int]": irVec(F64),
  "list[float]": irVec(F64),
} as const satisfies Record<string, IrType>;

export type ValueType = keyof typeof IR_TYPES;
/** What a function returns: a value or nothing. */
export type ResultType = ValueType | "None";
export type ListType = Extract<ValueType, `list[${string}]`>;
export type ElementType = "int" | "float";

export const irTypeOf = (type: ValueType): IrType => IR_TYPES[type];
export const isList = (type: ValueType): type is ListType => type.startsWith("list[");
export const isNumeric = (type: ValueType): boolean => type === "int" || type === "float" || type === "bool";
export const elementOf = (type: ListType): ElementType => (type === "list[int]" ? "int" : "float");
export const listOf = (type: ElementType): ListType => `list[${type}]`;

export function annotatedType(annotation: Expression): ValueType {
  const text = annotationText(annotation);
  return Object.hasOwn(IR_TYPES, text)
    ? (text as ValueType)
    : refuse(`the type '${text}' is not supported`, annotation);
}

export const annotatedResult = (annotation: Expression): ResultType =>
  annotation.kind === "none" ? "None" : annotatedType(annotation);

function annotationText(annotation: Expression): string {
  if (annotation.kind === "name") return annotation.name;
  if (annotation.kind === "index") return `${annotationText(annotation.object)}[${annotationText(annotation.index)}]`;
  return refuse("this is no type that is supported", annotation);
}
