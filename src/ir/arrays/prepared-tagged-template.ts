// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { prototypeMethodCandidate } from "../analysis/prototype-method-targets.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { demoteToLegacy } from "../outcomes.js";
import { irRuntimeFuncRef, irIntrinsicFuncRef } from "../callable-bindings.js";
import {
  callFunctionObject,
  dynamicMemberRead,
  functionObjectDynamicValue,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { isRepeatedTemplate } from "./template-object-homes.js";

/** TypeScript's `ContainsInvalidEscape`: the cooked string is undefined (§12.9.6.1 TV). */
const INVALID_ESCAPE = 1 << 11;

/**
 * §13.3.11 a tagged template whose tag is no Reference with a lowering of its own (`reference-forms.ts`): the tag, a
 * member's object its `this`, and {@link callTemplateTag}.
 */
export function lowerPreparedTemplate(
  expr: ts.TaggedTemplateExpression,
  home: ModuleBindingGlobal | undefined,
  host: FunctionObjectLoweringHost,
): IrValueId {
  const tag = skipOuterExpressions(expr.tag);
  const boxed = (source: ts.Expression) => functionObjectDynamicValue(host.lowerExpression(source), source, host);
  if (!ts.isPropertyAccessExpression(tag) && !ts.isElementAccessExpression(tag))
    return callTemplateTag(expr, boxed(tag), host.builder.emitDynUndefined(), home, host);
  const receiver = boxed(tag.expression);
  const callee = dynamicMemberRead(tag, receiver, host);
  return callTemplateTag(expr, callee, receiver, home, host, prototypeMethodCandidate(tag));
}

/**
 * The call of the function value `callee`, the tag's, with the site's template object and its substitutions. `home`
 * holds the template object of a site that may run again (`template-object-homes.ts`).
 */
export function callTemplateTag(
  expr: ts.TaggedTemplateExpression,
  callee: IrValueId,
  receiver: IrValueId,
  home: ModuleBindingGlobal | undefined,
  host: FunctionObjectLoweringHost,
  prototypeMethod?: string,
): IrValueId {
  if (!home && isRepeatedTemplate(expr))
    demoteToLegacy("body-shape-rejected", `ir/from-ast: tagged template in a called text (${host.funcName})`);
  const b = host.builder;
  const { template } = expr;
  const strings = home ? cachedTemplateObject(b, template, home) : templateObject(b, template);
  const substitutions = ts.isTemplateExpression(template) ? template.templateSpans.map((span) => span.expression) : [];
  const values = substitutions.map((source) =>
    b.emitCoerceToExternref(functionObjectDynamicValue(host.lowerExpression(source), source, host)),
  );
  return callFunctionObject(b, callee, receiver, [strings, ...values], prototypeMethod);
}

/** The site's template object, made by its first evaluation. */
function cachedTemplateObject(
  b: IrFunctionBuilder,
  template: ts.TemplateLiteral,
  home: ModuleBindingGlobal,
): IrValueId {
  const cached = b.emitGlobalGet(home.globalRef, home.type);
  return b.emitIfElseValue(
    b.emitRefIsNull(cached),
    () => {
      const made = templateObject(b, template);
      b.emitGlobalSet(home.globalRef, made);
      return made;
    },
    () => cached,
    home.type,
  );
}

/** §13.2.8.4 GetTemplateObject, steps 5 to 15: the frozen array of cooked strings, with its frozen `raw` one, an externref. */
function templateObject(b: IrFunctionBuilder, template: ts.TemplateLiteral): IrValueId {
  const parts = ts.isTemplateExpression(template)
    ? [template.head, ...template.templateSpans.map((span) => span.literal)]
    : [template];
  const string = (text: string) => b.emitCoerceToExternref(b.emitStringConst(text));
  const number = (value: number) => b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  const array = (values: readonly (string | undefined)[]) => {
    const length = number(values.length);
    const entries = values.flatMap((text, index) => [
      number(index),
      text === undefined ? b.emitCoerceToExternref(b.emitDynUndefined()) : string(text),
    ]);
    return b.emitCoerceToExternref(
      b.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [length, ...entries], irDynamic())!,
    );
  };
  const freeze = (object: IrValueId) => {
    const flag = b.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" }));
    b.emitCall(irIntrinsicFuncRef("js.object.set-integrity"), [object, flag], irVal({ kind: "i32", boolean: true }));
  };
  const raw = array(parts.map((part) => (part.rawText ?? part.text).replace(/\r\n?/g, "\n")));
  freeze(raw);
  const hasInvalidEscape = (part: ts.Node) =>
    ((part as { templateFlags?: number }).templateFlags ?? 0) & INVALID_ESCAPE;
  const cooked = array(parts.map((part) => (hasInvalidEscape(part) ? undefined : part.text)));
  emitDefineDataProperty(b, cooked, string("raw"), raw, NON_ENUMERABLE_DATA_DESCRIPTOR);
  freeze(cooked);
  return cooked;
}
