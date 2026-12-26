// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9341) Auto-accessors (`accessor x = 1;`, the decorators proposal) as the members they stand for, written into the
 * source: a private field with the value, and a getter and a setter of `x` that read and store it. Not written, and
 * refused by name later: one with a decorator or a modifier of TypeScript, one with a computed key that is more than a
 * name of a primitive value, which the two would evaluate twice, one whose initializer is an anonymous function, which
 * takes its name from the key, and `constructor`, which no field may be called.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { NATIVE_FUNCTION_SOURCE } from "../../shared/contracts/native-function-source.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { insertion, textMark, type TextEdit } from "../../shared/written-over-source.js";
import { isStaticElement } from "../../shared/class-syntax.js";
import { ts } from "../../ts-api.js";
import { WRITTEN_NAME_PREFIX } from "../eval/written-names.js";

const FIELD = `#${WRITTEN_NAME_PREFIX}accessor_`;

export function autoAccessorEdits(file: ts.SourceFile, oracle: TypeOracle): readonly TextEdit[] {
  if (!/\baccessor\b/.test(file.text) || file.text.includes(FIELD)) return [];
  return nodesOf(file, ts.isAutoAccessorPropertyDeclaration)
    .filter((member) => isServed(member, oracle))
    .flatMap(memberEdits);
}

const isServed = ({ modifiers, name, initializer }: ts.AutoAccessorPropertyDeclaration, oracle: TypeOracle): boolean =>
  modifiers!.every(({ kind }) => kind === ts.SyntaxKind.AccessorKeyword || kind === ts.SyntaxKind.StaticKeyword) &&
  (ts.isComputedPropertyName(name) ? readsPrimitive(name.expression, oracle) : name.text !== "constructor") &&
  !(initializer && isAnonymousFunctionDefinition(initializer));

/** Whether `key` may be read and converted twice: a name that holds a string, a number or a symbol. */
const readsPrimitive = (key: ts.Expression, oracle: TypeOracle): boolean =>
  ts.isIdentifier(key) && ["string", "number", "symbol"].includes(oracle.typeFactOf(key).kind);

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
