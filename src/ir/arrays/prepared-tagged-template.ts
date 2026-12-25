// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { templateTexts, type TemplateTexts } from "../../shared/template-texts.js";
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { NON_ENUMERABLE_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef, irIntrinsicFuncRef } from "../callable-bindings.js";
import { isLiteralDynamicCodeFile } from "../eval/literal-dynamic-code.js";
import {
  callNativeMemberWithValues,
  functionObjectDynamicValue,
  callFunctionObject,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrGlobalRef, type IrValueId } from "../nodes.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";

/** (#8955) Call the tag with the site's template object, which `home` holds from the site's first run on. */
export function lowerPreparedTemplate(
  expr: ts.TaggedTemplateExpression,
  home: IrGlobalRef | undefined,
  host: FunctionObjectLoweringHost,
): IrValueId | undefined {
  // Each run of an eval's text is a site of its own, which one home cannot hold.
  if (home === undefined || isLiteralDynamicCodeFile(expr.getSourceFile())) return;
  const tag = skipTransparentExpressions(expr.tag);
  const member = ts.isPropertyAccessExpression(tag);
  if (member && (tag.expression.kind === ts.SyntaxKind.SuperKeyword || !ts.isIdentifier(tag.name))) return;
  if (ts.isElementAccessExpression(tag)) return;
  const b = host.builder;
  const texts = templateTexts(expr.template);
  const boxed = (e: ts.Expression) => functionObjectDynamicValue(host.lowerExpression(e), e, host);
  const args = () => {
    const object = b.emitIfElseValue(
      b.emitDynTruthy(b.emitGlobalGet(home, irDynamic())),
      () => b.emitGlobalGet(home, irDynamic()),
      () => {
        const made = templateObject(b, texts);
        b.emitGlobalSet(home, made);
        return made;
      },
      irDynamic(),
    );
    return [object, ...texts.substitutions.map((source) => b.emitCoerceToExternref(boxed(source)))];
  };
  if (member) return callNativeMemberWithValues(b, boxed(tag.expression), tag, args);
  return callFunctionObject(b, boxed(tag), b.emitDynUndefined(), args());
}

/** The frozen array of the cooked texts, whose `raw` is the frozen array of the raw ones (§13.2.8.4 steps 5-16). */
function templateObject(b: IrFunctionBuilder, texts: TemplateTexts): IrValueId {
  const string = (text: string) => b.emitCoerceToExternref(b.emitStringConst(text));
  const number = (value: number) => b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  const array = (values: readonly (string | undefined)[]) => {
    const length = number(values.length);
    const entries = values.flatMap((text, index) => [
      number(index),
      text === undefined ? b.emitCoerceToExternref(b.emitDynUndefined()) : string(text),
    ]);
    return b.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [length, ...entries], irDynamic())!;
  };
  const freeze = (object: IrValueId) => {
    const flag = b.emitConst({ kind: "i32", value: 1 }, irVal({ kind: "i32" }));
    b.emitCall(irIntrinsicFuncRef("js.object.set-integrity"), [object, flag], irVal({ kind: "i32", boolean: true }));
  };
  const raw = b.emitCoerceToExternref(array(texts.raw));
  freeze(raw);
  const cooked = array(texts.cooked);
  const object = b.emitCoerceToExternref(cooked);
  emitDefineDataProperty(b, object, string("raw"), raw, NON_ENUMERABLE_DATA_DESCRIPTOR);
  freeze(object);
  return cooked;
}
