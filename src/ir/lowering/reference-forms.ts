// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The expression forms every Reference shares on the Prepared lane, lowered on the dynamic carrier: its read, an
 * assignment, a compound assignment or update, and a call or (#9123) a tagged template with its `this`. What the reference is made of, a name the
 * records of `with` bodies resolve (`object-environment.ts`), (#8385) a private name (`private-elements.ts`) or
 * (#8901) `super` (`super-references.ts`), is its module's.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import type { IrValueId } from "../nodes.js";

/** A Reference read and written on the carrier: a compound assignment or update reads it once and writes it once. */
export interface CarrierReference {
  read(): IrValueId;
  write(value: IrValueId): void;
}

/** A resolved Reference with the `this` of a call through it. */
export interface CallableReference extends CarrierReference {
  readonly base: IrValueId;
}

/**
 * The ordinary lowering the forms share with other references, in the scope they stand in: `operand` lowers a value as
 * a dynamic one, `compound` a compound assignment or update through a {@link CarrierReference}, and `call` a call or
 * tagged template of a function value with its `this`.
 */
export interface ReferenceFormHost {
  operand(expr: ts.Expression): IrValueId;
  compound(
    operand: ts.Expression,
    operator: ts.SyntaxKind,
    rhs: ts.Expression | null,
    reference: CarrierReference,
  ): { readonly old: IrValueId; readonly updated: IrValueId };
  call(expr: ts.CallExpression | ts.TaggedTemplateExpression, callee: IrValueId, thisValue: IrValueId): IrValueId;
}

/**
 * `expr` as a form of the reference `resolve` makes of an operand (outer parentheses skipped); `undefined` where it
 * makes none. The reference is resolved before a right side or an argument is evaluated (§13.15.2, §13.3.6.1).
 */
export function lowerReferenceForm(
  expr: ts.Expression,
  resolve: (operand: ts.Expression) => CallableReference | undefined,
  host: ReferenceFormHost,
): IrValueId | undefined {
  if (ts.isBinaryExpression(expr) && isAssignmentOperatorKind(expr.operatorToken.kind)) {
    const ref = resolve(skipOuterExpressions(expr.left));
    if (!ref) return undefined;
    if (expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
      return host.compound(expr.left, expr.operatorToken.kind, expr.right, ref).updated;
    const value = host.operand(expr.right);
    ref.write(value);
    return value;
  }
  if (
    (ts.isPrefixUnaryExpression(expr) || ts.isPostfixUnaryExpression(expr)) &&
    (expr.operator === ts.SyntaxKind.PlusPlusToken || expr.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    const ref = resolve(skipOuterExpressions(expr.operand));
    if (!ref) return undefined;
    const values = host.compound(expr.operand, expr.operator, null, ref);
    return ts.isPrefixUnaryExpression(expr) ? values.updated : values.old;
  }
  if (ts.isCallExpression(expr) || ts.isTaggedTemplateExpression(expr)) {
    const ref = resolve(skipOuterExpressions(ts.isCallExpression(expr) ? expr.expression : expr.tag));
    return ref && host.call(expr, ref.read(), ref.base);
  }
  return resolve(expr)?.read();
}
