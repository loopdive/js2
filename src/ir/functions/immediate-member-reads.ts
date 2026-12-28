// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NamespaceAccess } from "../modules/module-export-resolution.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrValueId } from "../core/nodes.js";
import { hasSpreadArgument } from "./counted-arguments.js";
import {
  type FunctionObjectLoweringHost,
  functionObjectDynamicValue,
  dynamicMemberRead,
} from "./function-object-lowering.js";

type Step = { named: ts.PropertyAccessExpression } | { indexed: ts.ElementAccessExpression; argument: number };

/** A fresh arrow which cannot observe its call frame. Every reference in the expression
 * names a plain parameter. Complete the proof before committing to argument evaluation. */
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
      steps.push({ named: value });
    } else {
      const key = skipOuterExpressions(value.argumentExpression);
      if (!ts.isIdentifier(key)) return;
      const argument = parameters.get(key.text);
      if (argument === undefined) return;
      steps.push({ indexed: value, argument });
    }
    value = skipOuterExpressions(value.expression);
  }
  const root = ts.isIdentifier(value) ? parameters.get(value.text) : undefined;
  if (root !== undefined && steps.length) return { root, steps: steps.reverse() };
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
  const args = call.arguments.map((arg) => functionObjectDynamicValue(cx.lowerExpression(arg), arg, cx));
  const expression = skipOuterExpressions(call.arguments[read.root]!);
  let value = args[read.root]!;
  for (const step of read.steps) {
    if ("named" in step) {
      const { name } = step.named;
      const live = step === read.steps[0] && ts.isIdentifier(expression) ? namespace({ expression, name }) : undefined;
      value = live ?? dynamicMemberRead(step.named, value, cx);
    } else value = dynamicMemberRead(step.indexed, value, cx, args[step.argument]!);
  }
  return value;
}
