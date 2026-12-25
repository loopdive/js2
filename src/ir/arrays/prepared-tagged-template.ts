// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { irRuntimeFuncRef, irIntrinsicFuncRef } from "../callable-bindings.js";
import { isLiteralDynamicCodeFile } from "../eval/literal-dynamic-code.js";
import {
  callNativeMemberWithValues,
  functionObjectDynamicValue,
  callFunctionObject,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";

export function lowerPreparedTemplate(
  expr: ts.TaggedTemplateExpression,
  host: FunctionObjectLoweringHost,
): IrValueId | undefined {
  let tag: ts.Expression = expr.tag;
  while (ts.isParenthesizedExpression(tag)) tag = tag.expression;
  if (
    !ts.isIdentifier(tag) &&
    !ts.isFunctionExpression(tag) &&
    !ts.isCallExpression(tag) &&
    !(ts.isPropertyAccessExpression(tag) && ts.isIdentifier(tag.expression) && ts.isIdentifier(tag.name))
  )
    return;
  // This script site runs at most once. A loop or function needs a per-realm
  // cache before it can share the same template object on repeated evaluation.
  let parent: ts.Node = expr;
  while (ts.isCallExpression(parent.parent) || ts.isParenthesizedExpression(parent.parent)) parent = parent.parent;
  if (
    !ts.isExpressionStatement(parent.parent) ||
    !ts.isSourceFile(parent.parent.parent) ||
    isLiteralDynamicCodeFile(expr.getSourceFile())
  )
    return;
  const b = host.builder;
  const t = expr.template;
  const parts = ts.isTemplateExpression(t) ? [t.head, ...t.templateSpans.map((span) => span.literal)] : [t];
  const substitutions = ts.isTemplateExpression(t) ? t.templateSpans.map((span) => span.expression) : [];
  const boxed = (e: ts.Expression) => functionObjectDynamicValue(host.lowerExpression(e), e, host);
  const string = (s: string) => b.emitCoerceToExternref(b.emitStringConst(s));
  const number = (value: number) => b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  const array = (values: (string | undefined)[]) => {
    const length = number(values.length);
    const entries = values.flatMap((s, i) => [
      number(i),
      s === undefined ? b.emitCoerceToExternref(b.emitDynUndefined()) : string(s),
    ]);
    return b.emitCoerceToExternref(
      b.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [length, ...entries], irDynamic())!,
    );
  };
  const freeze = (obj: IrValueId) => {
    const flag = b.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" }));
    b.emitCall(irIntrinsicFuncRef("js.object.set-integrity"), [obj, flag], irVal({ kind: "i32", boolean: true }));
  };
  const args = () => {
    const raw = array(parts.map((p) => (p.rawText ?? p.text).replace(/\r\n?/g, "\n")));
    freeze(raw);
    // TypeScript's ContainsInvalidEscape marks an undefined cooked element.
    const cooked = array(
      parts.map((p) => (((p as { templateFlags?: number }).templateFlags ?? 0) & (1 << 11) ? undefined : p.text)),
    );
    emitDefineDataProperty(b, cooked, string("raw"), raw, NON_ENUMERABLE_DATA_DESCRIPTOR);
    freeze(cooked);
    return [cooked, ...substitutions.map((s) => b.emitCoerceToExternref(boxed(s)))];
  };
  if (ts.isPropertyAccessExpression(tag)) return callNativeMemberWithValues(b, boxed(tag.expression), tag, args);
  return callFunctionObject(b, boxed(tag), b.emitDynUndefined(), args());
}
