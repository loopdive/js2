// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Variables with a type, and any value of it: the session gives them theirs before each run. */
import type { Annotation, Expression, ExpressionOf, StatementOf } from "../../syntax.js";
import { START } from "./names.js";

export const NONE: Expression = { kind: "none", ...START };
export const EMPTY_LIST: Expression = { kind: "list", elements: [], ...START };

type Declared = StatementOf<"assign"> & { readonly target: ExpressionOf<"name"> };

export const variable = (name: string, annotation: Annotation | undefined, empty: Expression): Declared => ({
  kind: "assign",
  target: { kind: "name", name, ...START },
  annotation,
  value: annotation ? firstValue(annotation) : empty,
  ...START,
});

/** Any value of the type. */
export function firstValue(annotation: Annotation): Expression {
  if (annotation.kind === "quoted") return firstValue(annotation.type);
  if (annotation.kind === "list") return EMPTY_LIST;
  if (annotation.kind === "dict") return { kind: "dict", entries: [], ...START };
  if (annotation.kind === "tuple") return { kind: "tuple", elements: annotation.elements.map(firstValue), ...START };
  if (annotation.kind !== "name") return NONE;
  switch (annotation.name) {
    case "int":
    case "float":
      return { kind: annotation.name, value: 0, ...START };
    case "bool":
      return { kind: "bool", value: false, ...START };
    case "str":
      return { kind: "str", value: "", ...START };
    default:
      return NONE;
  }
}
