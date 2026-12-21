// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isStoreTarget } from "../../shared/binding-writes.js";
import { forEachOwnScopeUse } from "../../shared/body-references-own-this.js";
import type { ScopeBinding } from "../from-ast.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { PROPERTY_KEY_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";

/** An internal environment slot, never a property or a source identifier. */
export const LITERAL_HOME = "[[HomeObject]]";

function homeMethod(fn: ts.Node): fn is ts.MethodDeclaration | ts.AccessorDeclaration {
  return (
    (ts.isMethodDeclaration(fn) || ts.isAccessor(fn)) &&
    (ts.isObjectLiteralExpression(fn.parent) || ts.isClassLike(fn.parent))
  );
}

/** The unit contract and its entry must agree on every hidden parameter. */
export function classHomeParameter(fn: ts.Node, lane: boolean): boolean {
  return lane && homeMethod(fn) && ts.isClassLike(fn.parent) && usesLiteralHome(fn);
}

/** Arrows inherit super. Nested methods have their own home, except in computed names. */
export function usesLiteralHome(fn: ts.Node): boolean {
  if (!ts.isArrowFunction(fn) && !homeMethod(fn)) return false;
  return (
    !!fn.body &&
    forEachOwnScopeUse(
      [...fn.parameters, fn.body],
      (node) => node.kind === ts.SyntaxKind.SuperKeyword,
      () => true,
    ) === true
  );
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function isSuperAccess(expr: ts.Expression): expr is Access {
  return (
    (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) &&
    expr.expression.kind === ts.SyntaxKind.SuperKeyword
  );
}

/** Refuse references that need an update, deletion or a different call protocol before admission. */
export function unsupportedLiteralSuper(fn: ts.FunctionLikeDeclaration): boolean {
  if (!fn.body || !homeMethod(fn)) return false;
  return (
    forEachOwnScopeUse(
      [...fn.parameters, fn.body],
      (node) => node.kind === ts.SyntaxKind.SuperKeyword,
      (use) => {
        const access = use.parent;
        if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return true;
        let reference: ts.Expression = access;
        while (ts.isParenthesizedExpression(reference.parent)) reference = reference.parent;
        const site = reference.parent;
        if (ts.isDeleteExpression(site) || (ts.isTaggedTemplateExpression(site) && site.tag === reference)) return true;
        if (
          ts.isCallExpression(site) &&
          site.expression === reference &&
          (site.questionDotToken || site.arguments.some(ts.isSpreadElement))
        )
          return true;
        if (
          isStoreTarget(access) &&
          !(
            ts.isBinaryExpression(site) &&
            site.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            site.left === access
          )
        )
          return true;
        return undefined;
      },
    ) === true
  );
}

function throwWhen(b: IrFunctionBuilder, cond: IrValueId, message: string): void {
  const then = b.collectBodyInstrs(() => {
    const text = b.emitCoerceToExternref(b.emitStringConst(message));
    b.emitThrow(b.emitCall(irIntrinsicFuncRef(REALM_TYPE_ERROR), [text], irDynamic())!);
  });
  b.emitIfStmt({ cond, then, else: [] });
}

/** MakeSuperPropertyReference takes the base after evaluating the key expression.
 * GetValue and PutValue convert the key only when consuming the reference, after
 * the assignment RHS. The receiver remains the current this even on a borrowed method.
 */
function emitLiteralSuper(
  b: IrFunctionBuilder,
  home: IrValueId,
  receiver: IrValueId,
  access: Access,
  lower: (e: ts.Expression) => IrValueId,
  strict: boolean,
  operation?: { args: readonly ts.Expression[] } | { rhs: ts.Expression },
): IrValueId {
  const self = b.emitCoerceToExternref(receiver);
  const computed = ts.isElementAccessExpression(access) ? lower(access.argumentExpression) : undefined;
  const base = b.emitCall(
    irIntrinsicFuncRef("js.object.get-prototype-of"),
    [b.typeOf(home).kind === "dynamic" ? b.emitCoerceToExternref(home) : home],
    irDynamic(),
  )!;
  const value = operation && "rhs" in operation ? lower(operation.rhs) : undefined;
  throwWhen(b, b.emitTagTest(base, JS_TAG_IDS.Null), "Cannot access property of null");
  const property = ts.isPropertyAccessExpression(access)
    ? b.emitStringConst(access.name.text)
    : b.emitCall(irRuntimeFuncRef(PROPERTY_KEY_HELPER), [computed!], irDynamic())!;
  const key = b.emitCoerceToExternref(property);
  const target = b.emitCoerceToExternref(base);
  if (value !== undefined) {
    const ok = b.emitCall(
      irIntrinsicFuncRef("js.object.set"),
      [target, key, b.emitCoerceToExternref(value), self],
      irBool(),
    )!;
    if (strict) throwWhen(b, b.emitUnary("i32.eqz", ok, irBool()), "Cannot assign to property");
    return value;
  }
  const result = b.emitCall(irIntrinsicFuncRef("js.object.get"), [target, key, self], irDynamic())!;
  if (!operation || !("args" in operation)) return result;
  const callee = b.emitCoerceToExternref(result);
  const values = operation.args.map((a) => b.emitCoerceToExternref(lower(a)));
  return b.emitCall(irClosureMethodReference(values.length), [self, callee, ...values], irDynamic())!;
}

interface HomeContext {
  builder: IrFunctionBuilder;
  scope: Map<string, ScopeBinding>;
  functionCodeStrict?: boolean;
}

export function withLiteralHome<T extends HomeContext>(cx: T, object: IrValueId): T {
  const scope = new Map(cx.scope);
  scope.set(LITERAL_HOME, { kind: "local", value: object, type: cx.builder.typeOf(object) });
  return { ...cx, scope };
}

export function literalSuper<T extends HomeContext>(
  cx: T,
  expr: ts.Expression,
  lower: (e: ts.Expression, cx: T) => IrValueId,
  operation?: { args: readonly ts.Expression[] } | { rhs: ts.Expression },
): IrValueId | undefined {
  if (!isSuperAccess(expr)) return;
  const home = cx.scope.get(LITERAL_HOME);
  if (home?.kind !== "local") return;
  const receiver = cx.scope.get("this");
  if (receiver?.kind !== "local") throw new Error("Missing receiver for object method super");
  return emitLiteralSuper(
    cx.builder,
    home.value,
    receiver.value,
    expr,
    (e) => lower(e, cx),
    cx.functionCodeStrict === true,
    operation,
  );
}
