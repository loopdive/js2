// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9341) Auto-accessors (`accessor x = 1;`, the decorators proposal) as the members they stand for, written into the
 * source: a private field with the value, and a getter and a setter of `x` that read and store it. Its decorators stay
 * on the field ({@link isAccessorStorage}). Not written, and refused by name later: one with a modifier of TypeScript, one
 * with a computed key that is not the name of a variable with one primitive value, which the two would evaluate twice,
 * one whose initializer is an anonymous function, which takes its name from the key, and `constructor`, which no field
 * may be called.
 */
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { insertion, textMark, type TextEdit } from "../../shared/written-over-source.js";
import { isPrivateField, isStaticElement, type PrivateFieldDeclaration } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import { calleeIsUnshadowedGlobal } from "../eval/literal-eval-site.js";
import { WRITTEN_NAME_PREFIX } from "../eval/written-names.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";

const FIELD = `#${WRITTEN_NAME_PREFIX}accessor_`;

/** (#10131) Whether `member` is the field of an auto-accessor: its getter and its setter follow it in the class. */
export const isAccessorStorage = (member: ts.ClassElement): member is PrivateFieldDeclaration =>
  ts.isPropertyDeclaration(member) && isPrivateField(member) && member.name.text.startsWith(FIELD);

/** The getter and the setter of the auto-accessor whose value `storage` holds. */
export function accessorFunctions(
  storage: PrivateFieldDeclaration,
): [ts.GetAccessorDeclaration, ts.SetAccessorDeclaration] {
  const { members } = storage.parent;
  const [getter, setter] = members.slice(members.indexOf(storage) + 1).filter(ts.isAccessor);
  return [getter as ts.GetAccessorDeclaration, setter as ts.SetAccessorDeclaration];
}

export function autoAccessorEdits(file: ts.SourceFile, checker: ts.TypeChecker): readonly TextEdit[] {
  if (!/\baccessor\b/.test(file.text) || file.text.includes(FIELD)) return [];
  return nodesOf(file, ts.isAutoAccessorPropertyDeclaration)
    .filter((member) => isServed(member, checker))
    .flatMap(memberEdits);
}

const SERVED_MODIFIERS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AccessorKeyword,
  ts.SyntaxKind.StaticKeyword,
  ts.SyntaxKind.Decorator,
]);

const isServed = (
  { modifiers, name, initializer }: ts.AutoAccessorPropertyDeclaration,
  checker: ts.TypeChecker,
): boolean =>
  modifiers!.every(({ kind }) => SERVED_MODIFIERS.has(kind)) &&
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
