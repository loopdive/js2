// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9341) Auto-accessors (`accessor x = 1;`, the decorators proposal) as the members they stand for, written into the
 * source: a private field with the value, and a getter and a setter of `x` that read and store it. Not written, and
 * refused by name later: one with a decorator or a modifier of TypeScript, one with a computed key, which the two would
 * evaluate twice, one whose initializer is an anonymous function, which takes its name from the key, and `constructor`,
 * which no field may be called.
 */
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { insertion, textMark, type TextEdit } from "../../shared/written-over-source.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import { WRITTEN_NAME_PREFIX } from "../eval/written-names.js";

export function autoAccessorEdits(file: ts.SourceFile): readonly TextEdit[] {
  if (!/\baccessor\b/.test(file.text) || file.text.includes(WRITTEN_NAME_PREFIX)) return [];
  return nodesOf(file, ts.isAutoAccessorPropertyDeclaration).filter(isServed).flatMap(memberEdits);
}

const isServed = ({ modifiers, name, initializer }: ts.AutoAccessorPropertyDeclaration): boolean =>
  modifiers!.every(({ kind }) => kind === ts.SyntaxKind.AccessorKeyword || kind === ts.SyntaxKind.StaticKeyword) &&
  !ts.isComputedPropertyName(name) &&
  name.text !== "constructor" &&
  !(initializer && isAnonymousFunctionDefinition(initializer));

function memberEdits(member: ts.AutoAccessorPropertyDeclaration, index: number): readonly TextEdit[] {
  const key = `${textMark(NATIVE_FUNCTION_SOURCE)}${member.name.getText()}`;
  const field = `#${WRITTEN_NAME_PREFIX}accessor_${index}`;
  const placement = isStaticElement(member) ? "static " : "";
  const get = `${placement}get ${key}() { return this.${field}; }`;
  const set = `${placement}set ${key}(value) { this.${field} = value; }`;
  const keyword = member.modifiers!.find(({ kind }) => kind === ts.SyntaxKind.AccessorKeyword)!;
  // Without a semicolon of its own, the field would go on with what follows.
  return [{ pos: keyword.getStart(), end: member.name.end, text: field }, insertion(member.end, `; ${get} ${set}`)];
}
