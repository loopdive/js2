// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10131) TypeScript's older decorators (`experimentalDecorators`) look like the ones of the ECMAScript proposal, which js2
 * runs, but get other arguments: the prototype, the name of the property and its descriptor. The declared types tell most
 * of them apart, and such a decorator is an error instead of a program with wrong values.
 */
import { aliasedSymbolAt } from "../shared/aliased-symbol.js";
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { decoratorsOf, isDecorated, otherAccessor } from "../shared/class-syntax.js";
import { someReturnedValue } from "../shared/function-returns.js";
import { nodesOf } from "../shared/syntax-nodes.js";
import { ts } from "../ts-api.js";
import { type WrittenKind, type WrittenKinds, writtenTypes } from "./written-types.js";

/** No code of TypeScript's own. */
const REFUSAL_CODE = 10131000;
const KEY_KINDS: ReadonlySet<WrittenKind> = new Set<WrittenKind>(["string", "symbol", "number"]);

/** (#10162) TypeScript's errors about decorators in places where its older ones have no meaning, by its codes. */
const MISPLACED = {
  1206: "Decorators are not valid here.",
  1207: "Decorators cannot be applied to multiple get/set accessors of the same name.",
  1249: "A decorator can only decorate a method implementation, not an overload.",
} as const;

/** An error at each declaration in `sources` whose older decorators have no meaning. It needs no check of types. */
export const misplacedDecorators = (sources: readonly ts.SourceFile[]): ts.Diagnostic[] =>
  decoratorsIn(sources).flatMap((decorator) => {
    const code =
      (decoratorsOf(decorator.parent)[0] ?? decorator) === decorator ? misplacement(decorator.parent) : undefined;
    return code ? [errorAt(decorator, code, MISPLACED[code])] : [];
  });

/** Why TypeScript's older decorators may not stand before `node` (`nodeCanBeDecorated` in its source). */
function misplacement(node: ts.Node): keyof typeof MISPLACED | undefined {
  if (ts.isClassDeclaration(node)) return undefined;
  if (ts.isParameter(node)) {
    const { parent: fn, name } = node;
    const takesOne = ts.isConstructorDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isSetAccessor(fn);
    const isThis = ts.isIdentifier(name) && name.text === "this";
    return takesOne && fn.body && !isThis && ts.isClassDeclaration(fn.parent) ? undefined : 1206;
  }
  if (ts.isMethodDeclaration(node) && !node.body) return 1249;
  if (!ts.isPropertyDeclaration(node) && !ts.isMethodDeclaration(node) && !ts.isAccessor(node)) return 1206;
  if (!ts.isClassDeclaration(node.parent) || ts.isPrivateIdentifier(node.name)) return 1206;
  if (ts.isPropertyDeclaration(node)) return undefined;
  if (!node.body) return 1206;
  const other = ts.isAccessor(node) ? otherAccessor(node) : undefined;
  return other && other.pos < node.pos && isDecorated(other) ? 1207 : undefined;
}

const decoratorsIn = (sources: readonly ts.SourceFile[]): readonly ts.Decorator[] =>
  sources.filter(({ text }) => text.includes("@")).flatMap((source) => nodesOf(source, ts.isDecorator));

/** An error at each decorator in `sources` that only the older decorators have: of a parameter, or by its declared types. */
export function olderDecoratorErrors(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): ts.Diagnostic[] {
  const kindsOf = writtenTypes(checker);
  return decoratorsIn(sources).flatMap((decorator) => {
    const reason = ts.isParameter(decorator.parent)
      ? "decorates a parameter"
      : olderArgument(signaturesOf(decorator.expression, checker), (type) => isKey(type, checker, kindsOf));
    return reason ? [refusal(decorator, reason)] : [];
  });
}

/** The signatures that the declaration of `decorator` writes: of a call, those of the function that it answers. */
function signaturesOf(decorator: ts.Expression, checker: ts.TypeChecker): readonly ts.Signature[] {
  const node = skipOuterExpressions(decorator);
  if (!ts.isCallExpression(node)) {
    const symbol = aliasedSymbolAt(checker, node);
    return symbol ? checker.getTypeOfSymbol(symbol).getCallSignatures() : [];
  }
  const factory = checker.getResolvedSignature(node)?.declaration;
  if (!factory) return [];
  if (factory.type && ts.isTypeNode(factory.type)) return checker.getTypeFromTypeNode(factory.type).getCallSignatures();
  return returnedFunctions(factory).flatMap((fn) => checker.getSignatureFromDeclaration(fn) ?? []);
}

/** The functions that `fn` answers as it writes them. */
function returnedFunctions(fn: ts.Node): readonly ts.SignatureDeclaration[] {
  const { body } = fn as ts.FunctionLikeDeclaration;
  const values: ts.Expression[] = [];
  if (body && ts.isBlock(body)) someReturnedValue(body, (value) => values.push(value) === 0);
  else if (body) values.push(body);
  return values
    .map(skipOuterExpressions)
    .filter((value) => ts.isArrowFunction(value) || ts.isFunctionExpression(value));
}

/** What each of `signatures` takes that the proposal does not pass: it calls with a value and a context object. */
function olderArgument(
  signatures: readonly ts.Signature[],
  namesKey: (type: ts.TypeNode) => boolean,
): string | undefined {
  const [reason, ...others] = signatures.map(({ parameters: [, second, third] }) => {
    const type = second && (second.valueDeclaration as ts.ParameterDeclaration | undefined)?.type;
    if (type && namesKey(type)) return "takes the name of a property as its second argument";
    return third && isRequired(third) ? "takes a third argument" : undefined;
  });
  return others.every(Boolean) ? reason : undefined;
}

/** Whether every value of `type` but a missing one is a property key. A type parameter says it by its bound. */
function isKey(type: ts.TypeNode, checker: ts.TypeChecker, kindsOf: (type: ts.TypeNode) => WrittenKinds): boolean {
  if (ts.isTypeOperatorNode(type) && type.operator === ts.SyntaxKind.KeyOfKeyword) return true;
  const parameter = ts.isTypeReferenceNode(type)
    ? checker.getSymbolAtLocation(type.typeName)?.declarations?.find(ts.isTypeParameterDeclaration)
    : undefined;
  if (parameter) return parameter.constraint !== undefined && isKey(parameter.constraint, checker, kindsOf);
  const kinds = [...(kindsOf(type) ?? ["object" as const])].filter((kind) => kind !== "undefined" && kind !== "null");
  return kinds.length > 0 && kinds.every((kind) => KEY_KINDS.has(kind));
}

const isRequired = ({ valueDeclaration }: ts.Symbol): boolean =>
  valueDeclaration !== undefined &&
  ts.isParameter(valueDeclaration) &&
  !valueDeclaration.questionToken &&
  !valueDeclaration.initializer &&
  !valueDeclaration.dotDotDotToken;

const refusal = (decorator: ts.Decorator, reason: string): ts.Diagnostic =>
  errorAt(
    decorator,
    REFUSAL_CODE,
    `\`${decorator.getText()}\` is written for TypeScript's older decorators (\`experimentalDecorators\`): it ${reason}. ` +
      "js2 runs the decorators of ECMAScript, which get the decorated value and a context object, unless the option " +
      "`experimentalDecorators` (--experimental-decorators) is on.",
  );

const errorAt = (decorator: ts.Decorator, code: number, messageText: string): ts.Diagnostic => ({
  category: ts.DiagnosticCategory.Error,
  code,
  file: decorator.getSourceFile(),
  start: decorator.getStart(),
  length: decorator.getWidth(),
  messageText,
});
