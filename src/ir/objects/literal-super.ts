// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachOwnScopeUse } from "../../shared/body-references-own-this.js";
import { homeClass, homeOwner, usesHomeObject } from "../../shared/home-object-references.js";
import { placementOf } from "../../shared/class-syntax.js";
import { classHomeObject, classRecordName } from "../classes/class-record.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { boundThis } from "../functions/this-binding.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import type { ScopeBinding } from "../from-ast.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { PROPERTY_KEY_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";

/** An internal environment slot, never a property or a source identifier. */
const HOME_OBJECT = "[[HomeObject]]";

/**
 * The bindings a closure's super references read from the code around it (`analyseClosureCaptures`): an object
 * method's home, and an arrow's `this` with its function's home, an object literal's or (#8947) its class's record. A
 * class member receives its record as a leading parameter (`classRecordContract`).
 */
export function homeBindings(fn: ts.Node, scope: ReadonlyMap<string, unknown>): readonly string[] {
  if (!usesHomeObject(fn)) return [];
  const arrow = ts.isArrowFunction(fn);
  const cls = homeClass(arrow ? homeOwner(fn) : fn);
  const home = cls ? classRecordName(cls) : HOME_OBJECT;
  if ((cls && !arrow) || !scope.has(home)) return [];
  return arrow ? [home, "this"] : [home];
}

type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function isSuperAccess(expr: ts.Expression): expr is Access {
  return (
    (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) &&
    expr.expression.kind === ts.SyntaxKind.SuperKeyword
  );
}

/**
 * Whether a `super` of `code`'s own is one no lowering takes: a property reference that needs an update or a different
 * call protocol, or any other `super`, but for a `super(…)` call where `admitsCall` (a class member's, which select
 * vets, `prepared-class-refusals.ts`).
 */
export function unsupportedSuperUse(code: ts.FunctionLikeDeclaration, admitsCall: boolean): boolean {
  return (
    forEachOwnScopeUse(
      [...code.parameters, code.body!],
      (node) => node.kind === ts.SyntaxKind.SuperKeyword,
      (use) => {
        const access = use.parent;
        if (admitsCall && ts.isCallExpression(access) && access.expression === use) return undefined;
        if (!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) return true;
        let reference: ts.Expression = access;
        while (ts.isParenthesizedExpression(reference.parent)) reference = reference.parent;
        const site = reference.parent;
        if (ts.isTaggedTemplateExpression(site) && site.tag === reference) return true;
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

/** {@link unsupportedSuperUse} of an object method or accessor, refused before admission. */
export const unsupportedLiteralSuper = (fn: ts.FunctionLikeDeclaration): boolean =>
  !!fn.body &&
  (ts.isMethodDeclaration(fn) || ts.isAccessor(fn)) &&
  ts.isObjectLiteralExpression(fn.parent) &&
  unsupportedSuperUse(fn, false);

type SuperOperation = { args: readonly ts.Expression[] } | { rhs: ts.Expression } | { delete: true };

/**
 * The receiver first (GetThisBinding, a ReferenceError before a derived constructor's `super(…)`), then the key
 * expression, then MakeSuperPropertyReference's base, [[HomeObject]].[[GetPrototypeOf]]() at this access. GetValue
 * and PutValue convert the key only when consuming the reference, after the assignment RHS; `delete` consumes none
 * (§13.5.1.2: a ReferenceError). The receiver remains the current this even on a borrowed method.
 */
function emitSuperReference(
  b: IrFunctionBuilder,
  home: IrValueId,
  receiver: IrValueId,
  access: Access,
  lower: (e: ts.Expression) => IrValueId,
  strict: boolean,
  operation?: SuperOperation,
): IrValueId {
  const self = b.emitCoerceToExternref(receiver);
  const computed = ts.isElementAccessExpression(access) ? lower(access.argumentExpression) : undefined;
  const base = b.emitCall(irIntrinsicFuncRef("js.object.get-prototype-of"), [home], irDynamic())!;
  if (operation && "delete" in operation)
    return throwRealmError("%ReferenceError%", "Unsupported reference to 'super'", b);
  const value = operation && "rhs" in operation ? lower(operation.rhs) : undefined;
  emitThrowTypeErrorIf(b, b.emitTagTest(base, JS_TAG_IDS.Null), "Cannot access property of null", REALM_TYPE_ERROR);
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
    if (strict)
      emitThrowTypeErrorIf(b, b.emitUnary("i32.eqz", ok, irBool()), "Cannot assign to property", REALM_TYPE_ERROR);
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

export function withHomeObject<T extends HomeContext>(cx: T, object: IrValueId): T {
  const scope = new Map(cx.scope);
  scope.set(HOME_OBJECT, { kind: "local", value: object, type: cx.builder.typeOf(object) });
  return { ...cx, scope };
}

/**
 * The [[HomeObject]] of the function a `super` in `node` belongs to: (#8947) a class member's, kept in its class's
 * record, or an object method's, bound in scope; `undefined` where `cx` has neither (off the Prepared lane).
 */
function homeObject(cx: HomeContext, node: ts.Node): IrValueId | undefined {
  const owner = homeOwner(node);
  const cls = homeClass(owner);
  const bound = cx.scope.get(cls ? classRecordName(cls) : HOME_OBJECT);
  if (bound?.kind !== "local") return undefined;
  if (!cls) return bound.value;
  return cx.builder.emitCoerceToExternref(
    classHomeObject(cx.builder, bound.value, placementOf(owner as ts.ClassElement)),
  );
}

/**
 * The value of `expr` where it is a super property reference, or `delete` of one, with `operation` its call or its
 * assignment; `undefined` for any other expression.
 */
export function superReference<T extends HomeContext>(
  cx: T,
  expr: ts.Expression,
  lower: (e: ts.Expression, cx: T) => IrValueId,
  operation?: Exclude<SuperOperation, { delete: true }>,
): IrValueId | undefined {
  const deleted = ts.isDeleteExpression(expr);
  const access = deleted ? skipOuterExpressions(expr.expression) : expr;
  if (!isSuperAccess(access)) return;
  const home = homeObject(cx, access.expression);
  if (home === undefined) return;
  const receiver = boundThis(cx);
  if (receiver === undefined) throw new Error("Missing receiver for a super reference");
  return emitSuperReference(
    cx.builder,
    home,
    receiver,
    access,
    (e) => lower(e, cx),
    cx.functionCodeStrict === true,
    deleted ? { delete: true } : operation,
  );
}
