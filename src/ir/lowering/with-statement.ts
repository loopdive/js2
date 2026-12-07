// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import type { WithVarInitializer } from "../../shared/var-declaration-lists.js";
import { PREPARED_WITH_OBJECT } from "../../shared/contracts/in-operator-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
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

/** Declaration instantiation has already established the outer bindings. Only initialized
 * declarations perform a write. Resolve the reference before evaluating its initializer. */
export function emitWithVarBody(
  expression: ts.Expression,
  writes: readonly WithVarInitializer[],
  builder: IrFunctionBuilder,
  lowerValue: (expr: ts.Expression) => IrValueId,
  assignOuter: (name: ts.Identifier, rhs: ts.Expression) => void,
): void {
  const receiver = builder.emitCall(irRuntimeFuncRef(PREPARED_WITH_OBJECT), [lowerValue(expression)], irDynamic());
  if (receiver === null) throw new Error("Prepared with ToObject has no result");
  for (const { name, initializer } of writes) {
    const key = builder.emitBox(builder.emitStringConst(name.text), irDynamic(JS_TAG_IDS.String));
    builder.emitIfStmt({
      cond: emitPreparedHasProperty(builder, receiver, key),
      then: builder.collectBodyInstrs(() => builder.emitDynMemberSet(receiver, key, lowerValue(initializer), true)),
      else: builder.collectBodyInstrs(() => assignOuter(name, initializer)),
    });
  }
}
