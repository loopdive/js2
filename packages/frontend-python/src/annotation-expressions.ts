// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A typed annotation can discard names and arguments needed for introspection. */
import type { Annotation, Expression } from "./syntax.js";
export const deferred = new WeakMap<Annotation, () => Expression>();
const parsed = new WeakMap<Annotation, Expression>();
export function annotationExpression(annotation: Annotation): Expression | undefined {
  const expr = parsed.get(annotation) ?? deferred.get(annotation)?.();
  if (expr) {
    parsed.set(annotation, expr);
    deferred.delete(annotation);
  }
  return expr;
}
