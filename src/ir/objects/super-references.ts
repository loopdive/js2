// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The Reference a `super` property makes (§13.3.7.3 MakeSuperPropertyReference), (#8309) in an object literal's code and
 * (#8901) in a class's: the property is looked up on the [[Prototype]] the home object has at that moment, with the
 * current `this` as its receiver, also in a borrowed method.
 *
 * A literal's home is a binding its methods capture ({@link withLiteralHome}); a class's homes are in its record
 * (`class-record.ts`). An arrow captures either ({@link superBindings}).
 */
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { placementOf } from "../../shared/class-syntax.js";
import type { ScopeBinding } from "../from-ast.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { classHome, classRecordName } from "../classes/class-record.js";
import { DERIVED_FRAME_NAMES, THIS_BINDINGS, type FrameScope } from "../classes/derived-constructors.js";
import { instanceInitializerName } from "../classes/class-initializer-units.js";
import type { GuardedKeyContext } from "../dynamic/guarded-keys.js";
import { throwRealmError } from "../functions/function-object-lowering.js";
import { boundThis } from "../functions/this-binding.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { lowerReferenceForm, type CallableReference, type ReferenceFormHost } from "../lowering/reference-forms.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { SHARED_OBJECT_OPERATION } from "../program/dynamic-object-operations.js";
import { SHARED_MEMBER_ACCESS } from "../program/dynamic-shared-member-access.js";
import { PROPERTY_KEY_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { literalFieldName } from "./literal-field-name.js";
import { forEachOwnSuper, homeElement, isSuperProperty, type SuperProperty } from "./super-syntax.js";

/** An internal environment slot, never a property or a source identifier. */
export const LITERAL_HOME = "[[HomeObject]]";

export function withLiteralHome<T extends { builder: IrFunctionBuilder; scope: Map<string, ScopeBinding> }>(
  cx: T,
  object: IrValueId,
): T {
  const scope = new Map(cx.scope);
  scope.set(LITERAL_HOME, { kind: "local", value: object, type: cx.builder.typeOf(object) });
  return { ...cx, scope };
}

/** The scope name that the home of `element` is found under. */
const homeName = ({ parent }: ts.Node): string => (ts.isClassLike(parent) ? classRecordName(parent) : LITERAL_HOME);

/**
 * The bindings of the code around `arrow` that its `super` reads: for a property its home and the `this`, for `super(…)`
 * the frame of its derived constructor and what runs the class's instance initializer.
 */
export function superBindings(arrow: ts.ArrowFunction): readonly string[] {
  const element = homeElement(arrow);
  if (!element) return [];
  const { parent } = element;
  const ofProperty = [homeName(element), ...THIS_BINDINGS];
  const ofCall = ts.isClassLike(parent)
    ? [...DERIVED_FRAME_NAMES, homeName(element), instanceInitializerName(parent)]
    : [];
  const names = new Set<string>();
  forEachOwnSuper(arrow, (use) => {
    for (const name of isSuperProperty(use) ? ofProperty : ofCall) names.add(name);
  });
  return [...names];
}

/** Where a `super` property stands: the scope that binds its home and `this`, and the shared reference forms. */
export interface SuperReferenceHost extends ReferenceFormHost {
  readonly builder: IrFunctionBuilder;
  readonly scope: FrameScope;
  readonly functionCodeStrict?: boolean;
  readonly resolver?: GuardedKeyContext["resolver"];
}

/** The [[HomeObject]] `access` reads; none where no home is in scope. */
function homeObject(access: SuperProperty, { builder, scope }: SuperReferenceHost): IrValueId | undefined {
  const element = homeElement(access);
  if (!element) return undefined;
  const held = scope.get(homeName(element))?.value;
  if (held === undefined || !ts.isClassLike(element.parent)) return held;
  return builder.emitCoerceToExternref(classHome(builder, held, placementOf(element)));
}

/** The key of a `super` property, by which its value is read and written. */
interface SuperKey {
  /** The property key: a computed one is converted here. */
  readonly propertyKey: () => IrValueId;
  /** The helpers of its [[Get]] and [[Set]]. */
  readonly get: string;
  readonly set: string;
}

/**
 * The key of `access`, a computed one evaluated here. That one may name a built-in member that the realm left out,
 * which the shared member access asks first; a spelled one the realm holds.
 */
function superKey(access: SuperProperty, { builder: b, operand, resolver }: SuperReferenceHost): SuperKey {
  const held = { get: SHARED_OBJECT_OPERATION.helperOf("get"), set: SHARED_OBJECT_OPERATION.helperOf("set") };
  const text = literalFieldName(access);
  if (text !== undefined)
    return { propertyKey: () => b.emitBox(b.emitStringConst(text), irDynamic(JS_TAG_IDS.String)), ...held };
  const computed = (access as ts.ElementAccessExpression).argumentExpression;
  const name = operand(computed);
  const propertyKey = () => b.emitCall(irRuntimeFuncRef(PROPERTY_KEY_HELPER), [name], irDynamic())!;
  // (#9190) The shared member access guards every key where the build guards keys, so not one that the source spells.
  if (resolver?.spelledKeys?.(computed).length === 1) return { propertyKey, ...held };
  return {
    propertyKey,
    get: SHARED_MEMBER_ACCESS.helperOf("get_from"),
    set: SHARED_MEMBER_ACCESS.helperOf("set_from"),
  };
}

/**
 * The Reference `operand` makes with `super`; `undefined` for any other operand. `this` is bound first, then the key is
 * evaluated, then the home is asked for its [[Prototype]]. GetValue and PutValue refuse a null one and only then convert
 * the key, once, so an assignment does so after its right side.
 */
export function superReference(operand: ts.Expression, host: SuperReferenceHost): CallableReference | undefined {
  if (!isSuperProperty(operand)) return undefined;
  const { builder: b } = host;
  const home = homeObject(operand, host);
  if (home === undefined) return undefined;
  const base = boundThis(host)!;
  const { get, set, propertyKey } = superKey(operand, host);
  const prototype = b.emitCall(irIntrinsicFuncRef("js.object.get-prototype-of"), [home], irDynamic())!;
  let resolved: readonly [object: IrValueId, key: IrValueId] | undefined;
  const property = () => {
    if (resolved) return resolved;
    const isNull = b.emitTagTest(prototype, JS_TAG_IDS.Null);
    emitThrowTypeErrorIf(b, isNull, "Cannot access property of null", REALM_TYPE_ERROR);
    resolved = [prototype, propertyKey()];
    return resolved;
  };
  const strict = host.functionCodeStrict === true;
  return {
    base,
    read: () => b.emitCall(irRuntimeFuncRef(get), [...property(), base], irDynamic())!,
    write: (value) => {
      const operands = [...property(), value, base];
      const stored = b.emitCall(irRuntimeFuncRef(set), operands, irBool())!;
      if (!strict) return;
      const failed = b.emitUnary("i32.eqz", stored, irBool());
      emitThrowTypeErrorIf(b, failed, "Cannot assign to property", REALM_TYPE_ERROR);
    },
  };
}

/** `expr` as a form of a `super` property; an optional call of one is a link of its chain (`optional-chain.ts`). */
export function lowerSuperReferenceForm(expr: ts.Expression, host: SuperReferenceHost): IrValueId | undefined {
  if (ts.isCallExpression(expr) && expr.questionDotToken) return undefined;
  if (!ts.isDeleteExpression(expr)) return lowerReferenceForm(expr, (operand) => superReference(operand, host), host);
  // §13.5.1.2 step 5.b: the reference is made, then refused.
  if (!superReference(skipOuterExpressions(expr.expression), host)) return undefined;
  return throwRealmError("%ReferenceError%", "Unsupported reference to 'super'", host.builder);
}
