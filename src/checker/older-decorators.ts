// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10131) TypeScript's older decorators (`experimentalDecorators`) look like the ones of the ECMAScript proposal, which js2
 * runs, but get other arguments: the prototype, the name of the property and its descriptor. The declared types tell most
 * of them apart, and such a decorator is an error instead of a program with wrong values.
 */
import { nodesOf } from "../shared/syntax-nodes.js";
import { ts } from "../ts-api.js";

/** No code of TypeScript's own. */
const REFUSAL_CODE = 10131000;
const KEY_TYPE = ts.TypeFlags.StringLike | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.NumberLike;

/** Not valid here; at both accessors of a property; at the signature of an overload. */
const MISPLACED: ReadonlySet<number> = new Set([1206, 1207, 1249]);

/** (#10162) TypeScript's own errors about decorators in places where its older ones have no meaning. */
export const misplacedDecorators = (
  diagnostics: readonly ts.Diagnostic[],
  sources: readonly ts.SourceFile[],
): ts.Diagnostic[] => diagnostics.filter(({ code, file }) => MISPLACED.has(code) && sources.includes(file!));

/** An error at each decorator in `sources` that only the older decorators have: of a parameter, or by its declared types. */
export const olderDecoratorErrors = (checker: ts.TypeChecker, sources: readonly ts.SourceFile[]): ts.Diagnostic[] =>
  sources
    .filter(({ text }) => text.includes("@"))
    .flatMap((source) => nodesOf(source, ts.isDecorator))
    .flatMap((decorator) => {
      const reason = ts.isParameter(decorator.parent) ? "decorates a parameter" : olderArgument(decorator, checker);
      return reason ? [refusal(decorator, reason)] : [];
    });

/** What every signature of `decorator` takes that the proposal does not pass: it calls with a value and a context object. */
function olderArgument({ expression }: ts.Decorator, checker: ts.TypeChecker): string | undefined {
  const [reason, ...others] = checker
    .getTypeAtLocation(expression)
    .getCallSignatures()
    .map(({ parameters: [, second, third] }) => {
      if (second && isKey(checker.getTypeOfSymbol(second), checker))
        return "takes the name of a property as its second argument";
      return third && isRequired(third) ? "takes a third argument" : undefined;
    });
  return others.every(Boolean) ? reason : undefined;
}

/** Whether every value of `type` but `undefined` is a property key; a type parameter and `keyof T` say it by their bound. */
function isKey(type: ts.Type, checker: ts.TypeChecker): boolean {
  const bound = checker.getNonNullableType(checker.getBaseConstraintOfType(type) ?? type);
  return bound.isUnion() ? bound.types.every((each) => isKey(each, checker)) : (bound.flags & KEY_TYPE) !== 0;
}

const isRequired = ({ valueDeclaration }: ts.Symbol): boolean =>
  valueDeclaration !== undefined &&
  ts.isParameter(valueDeclaration) &&
  !valueDeclaration.questionToken &&
  !valueDeclaration.initializer &&
  !valueDeclaration.dotDotDotToken;

const refusal = (decorator: ts.Decorator, reason: string): ts.Diagnostic => ({
  category: ts.DiagnosticCategory.Error,
  code: REFUSAL_CODE,
  file: decorator.getSourceFile(),
  start: decorator.getStart(),
  length: decorator.getWidth(),
  messageText:
    `\`${decorator.getText()}\` is written for TypeScript's older decorators (\`experimentalDecorators\`): it ${reason}. ` +
    "js2 runs the decorators of ECMAScript, which get the decorated value and a context object, unless the option " +
    "`experimentalDecorators` (--experimental-decorators) is on.",
});
