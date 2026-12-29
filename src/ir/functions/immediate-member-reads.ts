// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NamespaceAccess } from "../modules/module-export-resolution.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrValueId } from "../core/nodes.js";
import { hasSpreadArgument } from "./counted-arguments.js";
import {
  type FunctionObjectLoweringHost,
  callFunctionObject,
  functionObjectDynamicValue,
  dynamicMemberRead,
  memberCallCandidate,
} from "./function-object-lowering.js";

interface Step {
  readonly access: ts.PropertyAccessExpression | ts.ElementAccessExpression;
  readonly argument?: number;
}

function parameter(expr: ts.Expression, parameters: ReadonlyMap<string, number>) {
  const name = skipOuterExpressions(expr);
  return ts.isIdentifier(name) ? parameters.get(name.text) : undefined;
}

/** Only parameter references can be forwarded without further evaluation after GetValue. */
function methodCall(call: ts.CallExpression, parameters: ReadonlyMap<string, number>) {
  const access = skipOuterExpressions(call.expression);
  if (
    call.questionDotToken ||
    !ts.isPropertyAccessExpression(access) ||
    access.questionDotToken ||
    !ts.isIdentifier(access.name)
  )
    return;
  const args: number[] = [];
  for (const arg of call.arguments) {
    const index = parameter(arg, parameters);
    if (index === undefined) return;
    args.push(index);
  }
  return { access, args };
}

/** A fresh arrow which cannot observe its call frame. Every reference in the expression
 * is a plain parameter or a literal key. Complete the proof before committing to argument evaluation. */
function immediateMemberRead(call: ts.CallExpression, arrow: ts.ArrowFunction) {
  if (
    call.questionDotToken ||
    arrow.modifiers?.length ||
    ts.isBlock(arrow.body) ||
    arrow.parameters.length !== call.arguments.length ||
    hasSpreadArgument(call)
  )
    return;
  const parameters = new Map<string, number>();
  for (const p of arrow.parameters) {
    if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || parameters.has(p.name.text)) return;
    parameters.set(p.name.text, parameters.size);
  }
  const steps: Step[] = [];
  let value = skipOuterExpressions(arrow.body);
  while (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
    if (value.questionDotToken) return;
    if (ts.isPropertyAccessExpression(value)) {
      if (!ts.isIdentifier(value.name)) return;
      steps.push({ access: value });
    } else {
      const key = skipOuterExpressions(value.argumentExpression);
      const argument = parameter(key, parameters);
      if (argument === undefined && !ts.isNumericLiteral(key) && !ts.isStringLiteralLike(key)) return;
      steps.push({ access: value, argument });
    }
    value = skipOuterExpressions(value.expression);
  }
  const method = ts.isCallExpression(value) ? methodCall(value, parameters) : undefined;
  if (method) steps.push({ access: method.access });
  const root = parameter(method?.access.expression ?? value, parameters);
  if (root !== undefined && steps.length) return { root, steps: steps.reverse(), method };
}

/** Arguments, even unused ones, run before any Get. A later argument can reassign an
 * export, so resolve its live binding at the first Get, never at the namespace argument. */
export function lowerImmediateRead(
  call: ts.CallExpression,
  host: () => FunctionObjectLoweringHost,
  namespace: (access: NamespaceAccess) => IrValueId | undefined,
): IrValueId | undefined {
  const arrow = skipOuterExpressions(call.expression);
  if (!ts.isArrowFunction(arrow)) return;
  const read = immediateMemberRead(call, arrow);
  if (!read || forcesMiss()) return;
  const cx = host();
  // Sealed calls have their own lowering. A proven array's dot reader, for instance,
  // only knows about length, so it cannot load a method like join.
  if (read.method && cx.sealedSites?.member(read.method.access)) return;
  const args = call.arguments.map((arg) => functionObjectDynamicValue(cx.lowerExpression(arg), arg, cx));
  const expression = skipOuterExpressions(call.arguments[read.root]!);
  const receiver = args[read.root]!;
  let value = receiver;
  for (const { access, argument } of read.steps) {
    const first = access === read.steps[0]!.access;
    const live =
      first && ts.isPropertyAccessExpression(access) && ts.isIdentifier(expression)
        ? namespace({ expression, name: access.name })
        : undefined;
    value = live ?? dynamicMemberRead(access, value, cx, argument === undefined ? undefined : args[argument]);
    if (first && read.method) {
      const operands = read.method.args.map((index) => cx.builder.emitCoerceToExternref(args[index]!));
      value = callFunctionObject(cx.builder, value, receiver, operands, memberCallCandidate(read.method.access));
    }
  }
  return value;
}
