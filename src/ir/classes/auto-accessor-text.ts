// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9341) Auto-accessors (`accessor x = 1;`, the decorators proposal) as the members they stand for, written into the
 * source: a private field with the value, and a getter and a setter of `x` that read and store it. Not written, and
 * refused by name later: one with a decorator or a modifier of TypeScript, one with a computed key that is not the
 * name of a variable with one primitive value, which the two would evaluate twice, one whose initializer is an anonymous function, which
 * takes its name from the key, and `constructor`, which no field may be called.
 */
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { insertion, textMark, type TextEdit } from "../../shared/written-over-source.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import { calleeIsUnshadowedGlobal } from "../eval/literal-eval-site.js";
import { WRITTEN_NAME_PREFIX } from "../eval/written-names.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";

const FIELD = `#${WRITTEN_NAME_PREFIX}accessor_`;

export function autoAccessorEdits(file: ts.SourceFile, checker: ts.TypeChecker): readonly TextEdit[] {
  if (!/\baccessor\b/.test(file.text) || file.text.includes(FIELD)) return [];
  return nodesOf(file, ts.isAutoAccessorPropertyDeclaration)
    .filter((member) => isServed(member, checker))
    .flatMap(memberEdits);
}

const isServed = (
  { modifiers, name, initializer }: ts.AutoAccessorPropertyDeclaration,
  checker: ts.TypeChecker,
): boolean =>
  modifiers!.every(({ kind }) => kind === ts.SyntaxKind.AccessorKeyword || kind === ts.SyntaxKind.StaticKeyword) &&
  (ts.isComputedPropertyName(name) ? readsPrimitive(name.expression, checker) : name.text !== "constructor") &&
  !(initializer && isAnonymousFunctionDefinition(initializer));

/** Whether `key` may be read and converted twice: the name of a variable that only ever holds a primitive value. */
function readsPrimitive(key: ts.Expression, checker: ts.TypeChecker): boolean {
  const declaration = checker.getSymbolAtLocation(key)?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return false;
  const value = declaration.initializer;
  return (
    value !== undefined &&
    !preparedBindingRewritten(checker, declaration.name) &&
    (ts.isStringLiteralLike(value) ||
      ts.isNumericLiteral(value) ||
      (ts.isCallExpression(value) && calleeIsUnshadowedGlobal(value, "Symbol")))
  );
}

function memberEdits(member: ts.AutoAccessorPropertyDeclaration, index: number): readonly TextEdit[] {
  const key = `${textMark(NATIVE_FUNCTION_SOURCE)}${member.name.getText()}`;
  const field = `${FIELD}${index}`;
  const placement = isStaticElement(member) ? "static " : "";
  const get = `${placement}get ${key}() { return this.${field}; }`;
  const set = `${placement}set ${key}(value) { this.${field} = value; }`;
  const keyword = member.modifiers!.find(({ kind }) => kind === ts.SyntaxKind.AccessorKeyword)!;
  // Without a semicolon of its own, the field would go on with what follows.
  return [{ pos: keyword.getStart(), end: member.name.end, text: field }, insertion(member.end, `; ${get} ${set}`)];
}
