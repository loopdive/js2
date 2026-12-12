// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import { ts } from "../../ts-api.js";
import {
  isLiteralVarInitializer,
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
  readonly exit?: ts.ThrowStatement | ts.BreakOrContinueStatement;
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
  if (mutation) return { inner, writes: [mutation] };
  if (allowVar && !inner.length) {
    const writes = preparedWithVarInitializers(body);
    if (writes) return { inner, writes };
  }
  const writes: WithVarInitializer[] = [];
  let exit: WithWrites["exit"];
  for (const statement of ts.isBlock(body) ? body.statements : [body]) {
    const expr = ts.isExpressionStatement(statement) && statement.expression;
    if (
      expr &&
      ts.isBinaryExpression(expr) &&
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(expr.left) &&
      preparedWithBindingName(expr.left.text) &&
      isLiteralVarInitializer(expr.right)
    ) {
      if (!exit) writes.push({ name: expr.left, initializer: expr.right });
      continue;
    }
    // Even an unreachable declaration can bind a name at block entry. Validate the
    // complete body before accepting, and emit only the writes before its exit.
    if (exit || !isWithExit(statement)) return;
    exit = statement;
  }
  return { inner, writes, exit };
}

function isWithExit(statement: ts.Statement): statement is NonNullable<WithWrites["exit"]> {
  if (ts.isBreakOrContinueStatement(statement)) return true;
  if (!ts.isThrowStatement(statement)) return false;
  const { expression } = statement;
  return (
    isLiteralVarInitializer(expression) || (ts.isIdentifier(expression) && preparedWithBindingName(expression.text))
  );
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
  const readName = (name: ts.Identifier) => {
    const key = keyOf(name);
    const global = hasGlobalFallback(name);
    const { target, found } = resolveWithBinding(targets, key, builder, global ? name.text : undefined);
    return builder.emitIfElseValue(
      found,
      () => builder.emitDynMemberGet(target, key),
      () => (global ? lowerUnresolvableRead(name.text, builder) : lowerValue(name)),
      irDynamic(),
    );
  };
  for (const name of plan.inner) targets.push(toObject(readName(name)));
  for (const write of plan.writes) {
    const key = keyOf(write.name);
    const globalRead =
      "expr" in write && plan.inner.length > 0 && hasGlobalFallback(write.name) ? write.name.text : undefined;
    const { target, found } = resolveWithBinding(targets, key, builder, globalRead);
    builder.emitIfStmt({
      cond: found,
      then: builder.collectBodyInstrs(() => {
        if ("expr" in write) mutateMember(write, { target, key, sloppy: true });
        else builder.emitDynMemberSet(target, key, lowerValue(write.initializer), true);
      }),
      else: builder.collectBodyInstrs(() => {
        if (globalRead) {
          lowerUnresolvableRead(globalRead, builder);
        } else if (!("expr" in write) && ts.isBinaryExpression(write.name.parent) && hasGlobalFallback(write.name)) {
          // A sloppy assignment to an unresolvable reference uses the global object.
          // A var initializer instead retains its declared outer binding.
          const global = globalBindingProperty(builder, write.name.text, irDynamic());
          builder.emitDynMemberSet(global.target, key, lowerValue(write.initializer), true);
        } else writeOuter(write);
      }),
    });
  }
  if (plan.exit && ts.isThrowStatement(plan.exit)) {
    const expr = plan.exit.expression;
    const value = ts.isIdentifier(expr) ? readName(expr) : lowerValue(expr);
    builder.emitThrow(builder.emitCoerceToExternref(value));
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
