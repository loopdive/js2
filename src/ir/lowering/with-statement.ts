// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import { ts } from "../../ts-api.js";
import {
  preparedWithBindingName,
  preparedWithVarInitializers,
  type WithVarInitializer,
} from "../../shared/var-declaration-lists.js";
import { PREPARED_WITH_OBJECT } from "../../shared/contracts/in-operator-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { globalBindingProperty } from "../literal-dynamic-code-lowering.js";
import { lowerUnresolvableRead } from "../function-object-lowering.js";
import { irBool } from "../boolean-brand.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { demoteToLegacy, refuseUnselected } from "../outcomes.js";
import { emitPreparedHasProperty } from "../native-in.js";
import { irDynamic, type IrValueId } from "../nodes.js";

/**
 * #4206 first IR slice: a closed inline object literal plus an ordinary
 * synchronous function expression. Each literal field becomes a `withField`
 * scope binding backed by the one receiver SSA value. A closure captures that
 * receiver and rehydrates the field binding in `liftClosureBody`, so reads and
 * writes remain invocation-time object operations after this statement exits.
 */
export function closedWithEnvironment(
  statement: ts.WithStatement,
  builder: IrFunctionBuilder,
  funcName: string,
  unselected: true | undefined,
  lowerLiteral: (literal: ts.ObjectLiteralExpression) => IrValueId,
) {
  if (!ts.isObjectLiteralExpression(statement.expression) || !ts.isBlock(statement.statement))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: with target/body outside the closed-object IR slice (${funcName})`,
    );
  const receiver = lowerLiteral(statement.expression);
  const type = builder.typeOf(receiver);
  if (type.kind !== "object")
    refuseUnselected(unselected, "body-shape-rejected", `ir/from-ast: with target not closed (${funcName})`);
  const fields = type.shape.fields.map(
    ({ name, type }) => [name, { kind: "withField", receiver, name, type }] as const,
  );
  return { statements: statement.statement.statements, fields };
}

type Mutation = NonNullable<ReturnType<typeof withMutation>>;
type WithWrite = WithVarInitializer | Mutation;

interface WithWrites {
  readonly inner: readonly ts.Identifier[];
  readonly writes: readonly WithWrite[];
}

export function preparedWithWrites(body: ts.Statement, allowVar: boolean): WithWrites | undefined {
  const inner: ts.Identifier[] = [];
  for (;;) {
    while (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0]!;
    if (!ts.isWithStatement(body)) break;
    if (!ts.isIdentifier(body.expression) || !preparedWithBindingName(body.expression.text)) return;
    inner.push(body.expression);
    body = body.statement;
  }
  const mutation = withMutation(body);
  const writes = mutation ? [mutation] : allowVar && !inner.length ? preparedWithVarInitializers(body) : undefined;
  return writes && { inner, writes };
}

/** Resolve from innermost to outermost. An absent binding reaches lexical lookup at the caller. */
function resolveWithBinding(
  targets: readonly IrValueId[],
  key: IrValueId,
  b: IrFunctionBuilder,
  global: string | undefined,
) {
  if (targets.length === 1 && !global)
    return { target: targets[0]!, found: emitPreparedHasProperty(b, targets[0]!, key) };
  const lookup = (i: number): IrValueId => {
    if (i < 0 && !global) return b.emitDynUndefined();
    const target = i < 0 ? globalBindingProperty(b, global!, irDynamic()).target : targets[i]!;
    return b.emitIfElseValue(
      emitPreparedHasProperty(b, target, key),
      () => target,
      () => (i < 0 ? b.emitDynUndefined() : lookup(i - 1)),
      irDynamic(),
    );
  };
  const target = lookup(targets.length - 1);
  return { target, found: b.emitUnary("i32.eqz", b.emitTagTest(target, JS_TAG_IDS.Undefined), irBool()) };
}
/** Resolve each reference before reading the property or evaluating an initializer.
 * A getter may delete its property; PutValue still uses the original receiver. */
export function emitPreparedWithWrites(
  receiverValue: IrValueId,
  plan: WithWrites,
  builder: IrFunctionBuilder,
  lowerValue: (expr: ts.Expression) => IrValueId,
  mutateMember: (write: Mutation, member: { target: IrValueId; key: IrValueId; sloppy: boolean }) => void,
  writeOuter: (write: WithWrite) => void,
  hasGlobalFallback: (name: ts.Identifier) => boolean,
): void {
  const toObject = (value: IrValueId) => {
    const object = builder.emitCall(irRuntimeFuncRef(PREPARED_WITH_OBJECT), [value], irDynamic());
    if (object === null) throw new Error("Prepared with ToObject has no result");
    return object;
  };
  const keyOf = (name: ts.Identifier) =>
    builder.emitBox(builder.emitStringConst(name.text), irDynamic(JS_TAG_IDS.String));
  const targets = [toObject(receiverValue)];
  for (const name of plan.inner) {
    const key = keyOf(name);
    const global = hasGlobalFallback(name);
    const { target, found } = resolveWithBinding(targets, key, builder, global ? name.text : undefined);
    const value = builder.emitIfElseValue(
      found,
      () => builder.emitDynMemberGet(target, key),
      () => (global ? lowerUnresolvableRead(name.text, builder) : lowerValue(name)),
      irDynamic(),
    );
    targets.push(toObject(value));
  }
  for (const write of plan.writes) {
    const key = keyOf(write.name);
    const global = plan.inner.length > 0 && hasGlobalFallback(write.name);
    const { target, found } = resolveWithBinding(targets, key, builder, global ? write.name.text : undefined);
    builder.emitIfStmt({
      cond: found,
      then: builder.collectBodyInstrs(() => {
        if ("expr" in write) mutateMember(write, { target, key, sloppy: true });
        else builder.emitDynMemberSet(target, key, lowerValue(write.initializer), true);
      }),
      else: builder.collectBodyInstrs(() => {
        if (global) lowerUnresolvableRead(write.name.text, builder);
        else writeOuter(write);
      }),
    });
  }
}

/** A discarded mutation whose operands require only one name lookup in the with environment. */
function withMutation(body: ts.Statement) {
  while (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0]!;
  if (!ts.isExpressionStatement(body)) return;
  const expr = body.expression;
  if (ts.isBinaryExpression(expr)) {
    if (
      ts.isIdentifier(expr.left) &&
      preparedWithBindingName(expr.left.text) &&
      ts.isNumericLiteral(expr.right) &&
      isNumberCompoundAssignOperator(expr.operatorToken.kind)
    )
      return { name: expr.left, rhs: expr.right, op: expr.operatorToken.kind, expr };
  } else if (
    (ts.isPostfixUnaryExpression(expr) || ts.isPrefixUnaryExpression(expr)) &&
    (expr.operator === ts.SyntaxKind.PlusPlusToken || expr.operator === ts.SyntaxKind.MinusMinusToken) &&
    ts.isIdentifier(expr.operand) &&
    preparedWithBindingName(expr.operand.text)
  ) {
    return { name: expr.operand, rhs: null, op: expr.operator, expr };
  }
}
