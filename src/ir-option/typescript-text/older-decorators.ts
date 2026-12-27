// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10162) TypeScript's older decorators (`experimentalDecorators`) as JavaScript. The class is made without them, then
 * calls behind it decorate its members, those of instances first, and at last the class itself:
 * `class C { … } __js2_decorate([d], C.prototype, "m", null);`.
 *
 * What a decorator of the class answers takes the place of the class, also for the code inside it. So such a class is a
 * variable, which its first static block sets for the static elements: `let C; C = class { static { C = this; } … };`.
 */
import {
  decoratorsOf,
  findConstructorImplementation,
  isDecorated,
  isStaticElement,
} from "../../shared/class-syntax.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { isErased } from "../../shared/type-only-syntax.js";
import { ts } from "../../ts-api.js";
import type { TextEdits } from "./text-edits.js";

const DECORATE = "__js2_decorate";
const DECORATE_PARAMETER = "__js2_decorateParameter";

/** The functions that {@link olderDecorators} calls. `Reflect.decorate` is what the package reflect-metadata adds. */
export const OLDER_DECORATOR_HELPERS = `
function ${DECORATE}(decorators, target, key, property) {
  if (property === null) property = Object.getOwnPropertyDescriptor(target, key);
  const isMember = arguments.length > 2;
  let result = isMember ? property : target;
  if (typeof Reflect.decorate === "function") result = Reflect.decorate(decorators, target, key, property);
  else
    for (let index = decorators.length - 1; index >= 0; index--) {
      const decorator = decorators[index];
      if (decorator) result = (isMember ? decorator(target, key, result) : decorator(result)) || result;
    }
  if (isMember && result) Object.defineProperty(target, key, result);
  return result;
}
function ${DECORATE_PARAMETER}(index, decorator) {
  return (target, key) => decorator(target, key, index);
}
`;

/** Whether `node` is a decorator that {@link olderDecorators} moves behind its class. TypeScript refuses one in an expression. */
export function isOlderDecorator(node: ts.Node): node is ts.Decorator {
  if (!ts.isDecorator(node)) return false;
  const { parent } = node;
  const element = ts.isParameter(parent) ? parent.parent : parent;
  return ts.isClassDeclaration(ts.isClassDeclaration(element) ? element : element.parent);
}

/** What writes the JavaScript of the decorators of a class declaration. */
export interface DecoratorTexts {
  readonly edits: TextEdits;
  /** The JavaScript of an expression. */
  readonly textOf: (expression: ts.Expression) => string;
}

/** Writes the decorators of `node`; whether there are any. */
export function olderDecorators(node: ts.ClassDeclaration, texts: DecoratorTexts): boolean {
  const { edits } = texts;
  const own = [
    ...decoratorsOf(node).map(called(texts)),
    ...parameterDecorators(findConstructorImplementation(node), texts),
  ];
  const members = node.members.filter((member) => !ts.isConstructorDeclaration(member) && decoratesMember(member));
  if (own.length === 0 && members.length === 0) return false;

  const isVariable = own.length > 0 || !node.name;
  const name = node.name?.text ?? freeName(edits, "default");
  const ofInstances = members.filter((member) => !isStaticElement(member));
  const inOrder = [...ofInstances, ...members.filter(isStaticElement)];
  const calls = inOrder.map((member, index) => memberCall(member, name, `${name}_key${index}`, texts)).join(" ");
  if (isVariable) declareVariable(node, name, edits);
  // Only code of the class knows its private names.
  const isInside = inOrder.some(namesPrivate);
  if (isInside) edits.insert(node.members.end, ` static { ${calls} }`);
  const ofClass = own.length > 0 ? ` ${name} = ${DECORATE}([${own.join(", ")}], ${name});` : "";
  edits.insert(node.end, `${isVariable ? ";" : ""} ${isInside ? "" : calls}${ofClass}`);
  if (isVariable && isDefault(node)) edits.insert(node.end, ` export { ${name} as default };`);
  return true;
}

/** The call that decorates `member` of the class `name`. A key that only the run tells goes into a variable. */
function memberCall(member: ts.ClassElement, name: string, variable: string, texts: DecoratorTexts): string {
  const { edits, textOf } = texts;
  const keyOf = (): string => {
    const written = writtenKey(member.name!);
    if (written !== undefined) return written;
    const { expression } = member.name as ts.ComputedPropertyName;
    // The class of the JavaScript has no such member, so the call evaluates its key.
    if (isErased(member)) return textOf(expression);
    const key = freeName(edits, variable);
    edits.insert(edits.startOf(classOf(member)), `let ${key}; `);
    edits.insert(edits.startOf(expression), `${key} = `);
    return key;
  };
  const target = isStaticElement(member) ? name : `${name}.prototype`;
  // A field has no descriptor yet.
  const property =
    ts.isPropertyDeclaration(member) && !ts.isAutoAccessorPropertyDeclaration(member) ? "void 0" : "null";
  return `${DECORATE}([${memberDecorators(member, texts).join(", ")}], ${target}, ${keyOf()}, ${property});`;
}

/** Takes the text of `decorator` away. */
export const removeDecorator = (decorator: ts.Decorator, edits: TextEdits): void =>
  edits.remove(edits.startOf(decorator), edits.tokenAt(decorator.end));

const called =
  ({ textOf }: DecoratorTexts) =>
  ({ expression }: ts.Decorator): string =>
    textOf(expression);

const classOf = (member: ts.ClassElement): ts.ClassDeclaration => member.parent as ts.ClassDeclaration;

const parametersOf = (member: ts.ClassElement | undefined): readonly ts.ParameterDeclaration[] =>
  member && ts.isFunctionLike(member) ? member.parameters.filter((parameter) => !isErased(parameter)) : [];

/** The setter of the property of an accessor, whose decorators come with those of the accessor; else `member`. */
function withParameters(member: ts.ClassElement): ts.ClassElement | undefined {
  if (!ts.isGetAccessorDeclaration(member)) return member;
  const key = writtenKey(member.name);
  return classOf(member).members.find(
    (other) =>
      ts.isSetAccessorDeclaration(other) &&
      isStaticElement(other) === isStaticElement(member) &&
      key !== undefined &&
      writtenKey(other.name) === key,
  );
}

/** As in TypeScript, the decorators of a setter's parameter count only where the property has one itself. */
const decoratesMember = (member: ts.ClassElement): boolean =>
  isDecorated(member) || (!ts.isSetAccessorDeclaration(member) && parametersOf(member).some(isDecorated));

const parameterDecorators = (member: ts.ClassElement | undefined, texts: DecoratorTexts): string[] =>
  parametersOf(member).flatMap((parameter, index) =>
    decoratorsOf(parameter).map((decorator) => `${DECORATE_PARAMETER}(${index}, ${called(texts)(decorator)})`),
  );

const memberDecorators = (member: ts.ClassElement, texts: DecoratorTexts): string[] => [
  ...decoratorsOf(member).map(called(texts)),
  ...parameterDecorators(withParameters(member), texts),
];

/** Whether a decorator of `member` says `#name`. */
const namesPrivate = (member: ts.ClassElement): boolean =>
  [member, ...parametersOf(withParameters(member))]
    .flatMap(decoratorsOf)
    .some((decorator) => nodesOf(decorator, ts.isPrivateIdentifier).length > 0);

/** The key as the source writes it, unless only the run tells it. */
function writtenKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name)) return JSON.stringify(name.text);
  const literal = ts.isComputedPropertyName(name) ? name.expression : name;
  if (ts.isNumericLiteral(literal)) return literal.text;
  return ts.isStringLiteralLike(literal) ? JSON.stringify(literal.text) : undefined;
}

/** `name`, or it with a number behind it, that the source does not have. */
function freeName({ text }: TextEdits, name: string): string {
  let free = `${name}_1`;
  for (let index = 2; text.includes(free); index++) free = `${name}_${index}`;
  return free;
}

const isDefault = (node: ts.ClassDeclaration): boolean =>
  (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Default) !== 0;

const isExportWord = ({ kind }: ts.ModifierLike): boolean =>
  kind === ts.SyntaxKind.ExportKeyword || kind === ts.SyntaxKind.DefaultKeyword;

/** Makes the declaration of a class a variable `name`, which the class has as its name. */
function declareVariable(node: ts.ClassDeclaration, name: string, edits: TextEdits): void {
  const words = (node.modifiers ?? []).filter(isExportWord);
  // A namespace takes its `export` away itself.
  const isExported = words.length > 0 && ts.isSourceFile(node.parent) && !isDefault(node);
  edits.insert(edits.startOf(node), `${isExported ? "export " : ""}let ${name}; ${name} = `);
  if (ts.isSourceFile(node.parent))
    for (const word of words) edits.remove(edits.startOf(word), edits.tokenAt(word.end));
  if (node.name) edits.remove(edits.startOf(node.name), node.name.end);
  edits.insert(node.members.pos, ` static { ${name} = this; }`);
}
