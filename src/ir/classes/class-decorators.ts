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
 * The context a decorator gets has `kind`, `name` and, for an element, `static` and `private`. `addInitializer`,
 * `access` and `metadata` are not made: select refuses a program that names one, a decorated auto-accessor and
 * TypeScript's decorators of parameters ({@link decoratorRefusal}). A name the program computes is not found there and
 * reads `undefined`.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { decoratorsOf, hasDecorators, isDecorated, isStaticElement } from "../../shared/class-syntax.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { isPropertyKeyName } from "../../shared/identifier-positions.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import {
  callFunctionObject,
  dynamicMemberRead,
  type FunctionObjectLoweringHost,
} from "../functions/function-object-lowering.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { boxedBoolean, boxedString } from "../objects/boxed-constants.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { createLiteralObject } from "../objects/literal-descriptors.js";
import { recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { superReference, type SuperReferenceHost } from "../objects/super-references.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { privateReference, type PrivateReferenceHost } from "./private-elements.js";

const STRING = irDynamic(JS_TAG_IDS.String);
const STRICT = { loose: false, negate: false };

/** What a decorator's expression evaluated to: its function, and the `this` of its call. */
export interface EvaluatedDecorator {
  readonly callee: IrValueId;
  readonly thisValue: IrValueId;
}

export interface DecoratorHost {
  readonly builder: IrFunctionBuilder;
  evaluateDecorator(expression: ts.Expression): EvaluatedDecorator;
}

/** What is decorated, as its context says it; `name` is a property key or a string. */
interface Decorated {
  readonly kind: "class" | "method" | "getter" | "setter" | "field";
  readonly name: IrValueId;
  readonly element?: ts.ClassElement;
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
    (ts.isPropertyDeclaration(element) ? 2 : 0) + (isStaticElement(element) ? 0 : 1);
  for (const { define } of [...definitions].sort((left, right) => order(left) - order(right))) define();
}

/** `value`, or the function that the last of `decorators` to answer one put in its place. */
export function decorateValue(
  b: IrFunctionBuilder,
  decorators: readonly EvaluatedDecorator[],
  value: IrValueId,
  decorated: Decorated,
): IrValueId {
  return decorators.reduceRight((current, decorator) => {
    const answer = callDecorator(b, decorator, current, decorated);
    return b.emitIfElseValue(
      b.emitTagTest(answer, JS_TAG_IDS.Undefined),
      () => current,
      () => answer,
      irDynamic(),
    );
  }, value);
}

/** Calls the `decorators` of `field` and keeps what each answers in the class's `record`. */
export function decorateField(
  b: IrFunctionBuilder,
  decorators: readonly EvaluatedDecorator[],
  field: ts.PropertyDeclaration,
  name: IrValueId,
  record: IrValueId,
): void {
  for (const [index, decorator] of [...decorators.entries()].reverse()) {
    const answer = callDecorator(b, decorator, b.emitDynUndefined(), { kind: "field", name, element: field });
    setRecordSlot(b, record, initializerSlot(field, index), answer);
  }
}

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
      b.emitTagTest(initializer, JS_TAG_IDS.Undefined),
      () => current,
      () => callFunctionObject(b, initializer, receiver, [b.emitCoerceToExternref(current)]),
      irDynamic(),
    );
  }, value);

/** The record's slot of what a decorator of `field` answered: no field key's, which is a number, nor a home's. */
const initializerSlot = (field: ts.PropertyDeclaration, index: number): string =>
  `${field.parent.members.indexOf(field)}@${index}`;

/** The answer of a decorator on `value`, a TypeError where it is neither `undefined` nor a function. */
function callDecorator(
  b: IrFunctionBuilder,
  { callee, thisValue }: EvaluatedDecorator,
  value: IrValueId,
  decorated: Decorated,
): IrValueId {
  const answer = callFunctionObject(b, callee, thisValue, [b.emitCoerceToExternref(value), context(b, decorated)]);
  const isAccepted = b.emitIfElseValue(
    b.emitTagTest(answer, JS_TAG_IDS.Undefined),
    () => b.emitConst({ kind: "bool", value: true }, irBool()),
    () => b.emitDynEq(b.emitBox(b.emitDynTypeof(answer), STRING), boxedString(b, "function"), STRICT),
    irBool(),
  );
  const message = "A decorator must return a function or undefined";
  emitThrowTypeErrorIf(b, b.emitUnary("i32.eqz", isAccepted, irBool()), message, REALM_TYPE_ERROR);
  return answer;
}

/** CreateDecoratorContextObject: a fresh ordinary object for each call. */
function context(b: IrFunctionBuilder, { kind, name, element }: Decorated): IrValueId {
  const object = createLiteralObject(b);
  const define = (key: string, value: IrValueId) =>
    emitDefineDataProperty(
      b,
      object,
      b.emitCoerceToExternref(b.emitStringConst(key)),
      b.emitCoerceToExternref(value),
      FULL_DATA_DESCRIPTOR,
    );
  define("kind", boxedString(b, kind));
  define("name", name);
  if (element) {
    define("static", boxedBoolean(b, isStaticElement(element)));
    define("private", boxedBoolean(b, element.name !== undefined && ts.isPrivateIdentifier(element.name)));
  }
  return object;
}

/** The members of a decorator's context the path does not make. */
const UNMADE_CONTEXT_MEMBERS: ReadonlySet<string> = new Set(["addInitializer", "access", "metadata"]);

/** What of the decorators of `node`, one of the program's `sources`, the path does not run; else `undefined`. */
export function decoratorRefusal(node: ts.ClassLikeDeclaration, sources: readonly ts.SourceFile[]): string | undefined {
  if (node.members.some((member) => ts.isFunctionLike(member) && member.parameters.some(isDecorated)))
    return "a decorator of a parameter";
  if (node.members.some((member) => ts.isAutoAccessorPropertyDeclaration(member) && isDecorated(member)))
    return "a decorator of an auto-accessor";
  if (!hasDecorators(node)) return undefined;
  for (const source of sources) {
    const named = unmadeMemberNamed(source);
    if (named) return `a decorator in a program that names \`${named}\`, which its context does not have`;
  }
  return undefined;
}

/** The first property key or string in `node` that is one of them. */
function unmadeMemberNamed(node: ts.Node): string | undefined {
  const key = ts.isStringLiteralLike(node) || (ts.isIdentifier(node) && isPropertyKey(node)) ? node.text : undefined;
  if (key !== undefined && UNMADE_CONTEXT_MEMBERS.has(key)) return key;
  return ts.forEachChild(node, unmadeMemberNamed);
}

/** `access` in `c.access`, `{ access: a }` and the shorthand `{ access }`, a pattern's or a literal's. */
const isPropertyKey = (node: ts.Identifier): boolean =>
  isPropertyKeyName(node) ||
  ts.isShorthandPropertyAssignment(node.parent) ||
  (ts.isBindingElement(node.parent) && ts.isObjectBindingPattern(node.parent.parent) && !node.parent.propertyName);
