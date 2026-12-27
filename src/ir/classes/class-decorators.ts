// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9161) Decorators of a class value on the Prepared path (the TC39 decorators proposal, stage 3), run by
 * ClassDefinitionEvaluation (`class-values.ts`): each decorator's expression is evaluated where it stands, the class's
 * before its heritage and an element's before its key, and all are called once every element has been evaluated, the
 * innermost first ({@link decorationOrder}).
 *
 * A decorator of a class, method or accessor may answer a function that takes the place of its value. One of a field may
 * answer a function that maps the field's initial value; the class's record keeps it for the initializer unit
 * ({@link decoratedInitialValue}).
 *
 * (#10131) An auto-accessor (`auto-accessor-text.ts`) is decorated as one element: its decorators may answer an object with
 * another getter, setter or function for the initial value. What each decorator gets as its context is in
 * `decorator-context.ts`, what it adds there in `extra-initializers.ts`. TypeScript's decorators of parameters are
 * refused ({@link decoratorRefusal}).
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { decoratorsOf, isDecorated, isStaticElement, type ClassPlacement } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import { isFunction, isUndefined, not } from "../dynamic/value-tests.js";
import type { BuiltInFunctionHost } from "../functions/built-in-function.js";
import {
  callFunctionObject,
  dynamicMemberRead,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { boxedString } from "../objects/boxed-constants.js";
import { createLiteralObject } from "../objects/literal-descriptors.js";
import { recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { superReference, type SuperReferenceHost } from "../objects/super-references.js";
import { IS_OBJECT_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { isAccessorStorage } from "./auto-accessor-text.js";
import { decoratorContext, defineProperty, type Decorated } from "./decorator-context.js";
import { emitDecorationState, emitInitializerList, finishDecoration } from "./extra-initializers.js";
import { privateReference, type PrivateReferenceHost } from "./private-elements.js";

/** What a decorator's expression evaluated to: its function, and the `this` of its call. */
export interface EvaluatedDecorator {
  readonly callee: IrValueId;
  readonly thisValue: IrValueId;
}

export interface DecoratorHost extends BuiltInFunctionHost {
  evaluateDecorator(expression: ts.Expression): EvaluatedDecorator;
}

/** DecoratorEvaluation: the value of `expression`, and the object it is a member of as its `this`. */
export function evaluateDecorator(
  expression: ts.Expression,
  references: PrivateReferenceHost & SuperReferenceHost,
  members: FunctionObjectLoweringHost,
): EvaluatedDecorator {
  const callee = skipOuterExpressions(expression);
  const reference = privateReference(callee, references) ?? superReference(callee, references);
  if (reference) return { callee: reference.read(), thisValue: reference.base };
  if (ts.isOptionalChain(callee) || !(ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)))
    return { callee: references.operand(callee), thisValue: references.builder.emitDynUndefined() };
  const thisValue = references.operand(callee.expression);
  return { callee: dynamicMemberRead(callee, thisValue, members), thisValue };
}

export const evaluateDecorators = (cx: DecoratorHost, node: ts.Node): readonly EvaluatedDecorator[] =>
  decoratorsOf(node).map(({ expression }) => cx.evaluateDecorator(expression));

/** What calls the decorators of `element` and defines it, once all elements are evaluated. */
export interface ElementDefinition {
  readonly element: ts.ClassElement;
  readonly define: () => void;
}

/** Defines the elements in the order their decorators are called: methods and accessors before fields, static ones first. */
export function defineInDecorationOrder(definitions: readonly ElementDefinition[]): void {
  const order = ({ element }: ElementDefinition) =>
    (ts.isPropertyDeclaration(element) && !isAccessorStorage(element) ? 2 : 0) + (isStaticElement(element) ? 0 : 1);
  for (const { define } of [...definitions].sort((left, right) => order(left) - order(right))) define();
}

/** `value`, or the function that the last of `decorators` to answer one put in its place. */
export function decorateValue(
  cx: BuiltInFunctionHost,
  decorators: readonly EvaluatedDecorator[],
  value: IrValueId,
  decorated: Decorated,
): IrValueId {
  return decorators.reduceRight(
    (current, decorator) => orElse(cx.builder, functionAnswer(cx, decorator, current, decorated), current),
    value,
  );
}

/** Calls the `decorators` of `field` and keeps what each answers in the class's record. */
export function decorateField(
  cx: BuiltInFunctionHost,
  decorators: readonly EvaluatedDecorator[],
  field: ts.PropertyDeclaration,
  decorated: Decorated,
): void {
  const { builder: b } = cx;
  for (const [index, decorator] of [...decorators.entries()].reverse()) {
    const answer = functionAnswer(cx, decorator, b.emitDynUndefined(), decorated);
    setRecordSlot(b, decorated.element!.record, initializerSlot(field, index), answer);
  }
}

/** The function objects of an auto-accessor. */
export interface AccessorPair {
  readonly get: IrValueId;
  readonly set: IrValueId;
}

/**
 * Calls the `decorators` of the auto-accessor whose value `storage` holds. Each gets an object with the functions so far
 * and may answer one with others, and with an `init` for the initial value, which the class's record keeps.
 */
export function decorateAccessor(
  cx: BuiltInFunctionHost,
  decorators: readonly EvaluatedDecorator[],
  storage: ts.PropertyDeclaration,
  pair: AccessorPair,
  decorated: Decorated,
): AccessorPair {
  const { builder: b } = cx;
  return [...decorators.entries()].reduceRight((current, [index, decorator]) => {
    const value = createLiteralObject(b);
    defineProperty(b, value, "get", current.get);
    defineProperty(b, value, "set", current.set);
    const answer = callDecorator(cx, decorator, value, decorated);
    requireUndefinedOr(b, isObject, answer, "A decorator of an accessor must return an object or undefined");
    const [get, set, init] = ["get", "set", "init"].map((name) => {
      const member = whereDefined(b, answer, () => b.emitDynMemberGet(answer, boxedString(b, name)));
      return requireUndefinedOr(b, isFunction, member, `The \`${name}\` of a decorated accessor must be a function`);
    });
    setRecordSlot(b, decorated.element!.record, initializerSlot(storage, index), init!);
    return { get: orElse(b, get!, current.get), set: orElse(b, set!, current.set) };
  }, pair);
}

const isObject = (b: IrFunctionBuilder, value: IrValueId): IrValueId =>
  b.emitCall(irRuntimeFuncRef(IS_OBJECT_HELPER), [value], irBool())!;

/** What `read` gives where `value` is not `undefined`, else `undefined`. */
const whereDefined = (b: IrFunctionBuilder, value: IrValueId, read: () => IrValueId): IrValueId =>
  b.emitIfElseValue(isUndefined(b, value), () => b.emitDynUndefined(), read, irDynamic());

/** `value`, or `other` where it is `undefined`. */
const orElse = (b: IrFunctionBuilder, value: IrValueId, other: IrValueId): IrValueId =>
  b.emitIfElseValue(
    isUndefined(b, value),
    () => other,
    () => value,
    irDynamic(),
  );

/** The initial `value` of `field` on `receiver`, mapped by what its decorators answered, the outermost first. */
export const decoratedInitialValue = (
  b: IrFunctionBuilder,
  field: ts.PropertyDeclaration,
  receiver: IrValueId,
  record: IrValueId | undefined,
  value: IrValueId,
): IrValueId =>
  decoratorsOf(field).reduce((current, _decorator, index) => {
    const initializer = recordSlot(b, record!, initializerSlot(field, index));
    return b.emitIfElseValue(
      isUndefined(b, initializer),
      () => current,
      () => callFunctionObject(b, initializer, receiver, [b.emitCoerceToExternref(current)]),
      irDynamic(),
    );
  }, value);

/** The record's slot of what a decorator of `field` answered: no field key's, which is a number, nor a home's. */
const initializerSlot = (field: ts.PropertyDeclaration, index: number): string =>
  `${field.parent.members.indexOf(field)}@${index}`;

/** The record's slot of the initializers added for `owner`: a field, or all methods and accessors of a placement. */
const initializersSlot = (owner: ts.PropertyDeclaration | ClassPlacement): string =>
  `initializers of ${typeof owner === "string" ? owner : owner.parent.members.indexOf(owner)}`;

/** A new list of the initializers added for `owner`, kept in the class's `record`. */
export function makeInitializerList(
  b: IrFunctionBuilder,
  record: IrValueId,
  owner: ts.PropertyDeclaration | ClassPlacement,
): IrValueId {
  const list = emitInitializerList(b);
  setRecordSlot(b, record, initializersSlot(owner), list);
  return list;
}

export const initializerList = (
  b: IrFunctionBuilder,
  record: IrValueId,
  owner: ts.PropertyDeclaration | ClassPlacement,
): IrValueId => recordSlot(b, record, initializersSlot(owner));

/** The answer of a decorator on `value`; its context's `addInitializer` ends with the call. */
function callDecorator(
  cx: BuiltInFunctionHost,
  { callee, thisValue }: EvaluatedDecorator,
  value: IrValueId,
  decorated: Decorated,
): IrValueId {
  const { builder: b } = cx;
  const state = emitDecorationState(b, decorated.initializers);
  const operands = [coerceIrValueToExternref(b, value), decoratorContext(cx, decorated, state)];
  const answer = callFunctionObject(b, callee, thisValue, operands);
  finishDecoration(b, state);
  return answer;
}

/** The function a decorator answers, or `undefined`; a TypeError for anything else. */
const functionAnswer = (
  cx: BuiltInFunctionHost,
  decorator: EvaluatedDecorator,
  value: IrValueId,
  decorated: Decorated,
): IrValueId =>
  requireUndefinedOr(
    cx.builder,
    isFunction,
    callDecorator(cx, decorator, value, decorated),
    "A decorator must return a function or undefined",
  );

/** `value`, a TypeError with `message` where it is not `undefined` and fails the `test`. */
function requireUndefinedOr(
  b: IrFunctionBuilder,
  test: typeof isFunction,
  value: IrValueId,
  message: string,
): IrValueId {
  const isAccepted = b.emitIfElseValue(
    isUndefined(b, value),
    () => b.emitConst({ kind: "bool", value: true }, irBool()),
    () => test(b, value),
    irBool(),
  );
  emitThrowTypeErrorIf(b, not(b, isAccepted), message, REALM_TYPE_ERROR);
  return value;
}

/** What of the decorators of `node` the path does not run; else `undefined`. */
export const decoratorRefusal = (node: ts.ClassLikeDeclaration): string | undefined =>
  node.members.some((member) => ts.isFunctionLike(member) && member.parameters.some(isDecorated))
    ? "a decorator of a parameter"
    : undefined;
