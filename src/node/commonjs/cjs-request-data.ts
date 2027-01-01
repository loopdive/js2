// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Discover strings held in a table without running the requesting program.
 * Unknown keys select all own entries. The command still performs the lookup. */
import { memberName } from "./cjs-wrapper-names.js";
import { resolvesToSourceBinding } from "../../ir/analysis/ast-scope.js";
import { ts } from "../../ts-api.js";
import { destructuredMember, importedId, requestInitializer } from "./cjs-request-builders.js";

export type ReadJson = (file: string, id: string) => string | undefined;
type Names = readonly string[];
type Key = Names | undefined;
type Values = (node: ts.Expression) => Names | undefined;
export const REQUEST_LIMIT = 64;

function parseArgument(call: ts.CallExpression) {
  const callee = ts.isIdentifier(call.expression) ? requestInitializer(call.expression) : call.expression;
  if (!callee || !(ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee))) return;
  const object = callee.expression;
  if (
    memberName(callee) !== "parse" ||
    !ts.isIdentifier(object) ||
    object.text !== "JSON" ||
    resolvesToSourceBinding(object)
  )
    return;
  if (call.arguments.length === 1 && !ts.isSpreadElement(call.arguments[0]!)) return call.arguments[0];
}

function selectJson(texts: Names, keys: Key[]): Names | undefined {
  const names = new Set<string>();
  for (const text of texts) {
    let rows: unknown[];
    try {
      rows = [JSON.parse(text)];
    } catch (error) {
      // Invalid JSON throws during argument evaluation. No request reaches
      // the loader for that input. Never substitute a compile-time error.
      if (error instanceof SyntaxError) continue;
      throw error;
    }
    for (const key of keys) {
      const next: unknown[] = [];
      for (const row of rows) {
        if (row === null || typeof row !== "object") return;
        for (const name of key ?? Object.keys(row)) {
          if (next.length >= REQUEST_LIMIT) return;
          if (!Object.hasOwn(row, name)) {
            if (name in row) return;
            next.push(undefined);
          } else next.push((row as Record<string, unknown>)[name]);
        }
      }
      if (!next.length) return;
      rows = next;
    }
    for (const row of rows) {
      if (row !== null && typeof row === "object") return;
      if (typeof row !== "string") continue;
      names.add(row);
      if (names.size > REQUEST_LIMIT) return;
    }
  }
  return [...names];
}

function entries(node: ts.Expression) {
  const items = new Map<string, ts.Expression>();
  if (ts.isArrayLiteralExpression(node)) {
    if (node.elements.length > REQUEST_LIMIT) return;
    for (const [index, item] of node.elements.entries()) {
      if (ts.isSpreadElement(item) || ts.isOmittedExpression(item)) return;
      items.set(String(index), item);
    }
  } else if (ts.isObjectLiteralExpression(node)) {
    if (node.properties.length > REQUEST_LIMIT) return;
    for (const item of node.properties) {
      if (ts.isShorthandPropertyAssignment(item)) items.set(item.name.text, item.name);
      else if (ts.isPropertyAssignment(item)) {
        const name = item.name;
        if (
          !(ts.isStringLiteralLike(name) || ts.isIdentifier(name) || ts.isNumericLiteral(name)) ||
          name.text === "__proto__"
        )
          return;
        items.set(name.text, item.initializer);
      } else return;
    }
  }
  if (items.size) return items;
}

export function dataNames(use: ts.Expression, values: Values, read?: ReadJson): Names | undefined {
  let remaining = 256;
  function select(node: ts.Expression, keys: Key[]): Names | undefined {
    if (--remaining < 0 || keys.length > REQUEST_LIMIT) return;
    if (ts.isParenthesizedExpression(node)) return select(node.expression, keys);
    if (ts.isIdentifier(node)) {
      const init = requestInitializer(node);
      if (init) return select(init, keys);
      const ref = destructuredMember(node);
      if (ref) return select(ref.object, [[ref.key], ...keys]);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) return select(node.expression, [[node.name.text], ...keys]);
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      const names = ts.isNumericLiteral(key) ? [key.text] : values(key);
      return select(node.expression, [names, ...keys]);
    }
    if (ts.isCallExpression(node)) {
      const argument = parseArgument(node);
      if (argument) {
        const texts = values(argument);
        if (texts) return selectJson(texts, keys);
      } else if (read) {
        const id = importedId(node);
        if (!id) return;
        const text = read(node.getSourceFile().fileName, id);
        if (text !== undefined) return selectJson([text.replace(/^\uFEFF/, "")], keys);
      }
      return;
    }
    if (!keys.length) return;
    const items = entries(node);
    if (!items) return;
    const result = new Set<string>();
    for (const name of keys[0] ?? items.keys()) {
      const item = items.get(name);
      if (!item) return;
      const names = keys.length === 1 ? values(item) : select(item, keys.slice(1));
      if (!names) return;
      for (const value of names) result.add(value);
      if (result.size > REQUEST_LIMIT) return;
    }
    return result.size ? [...result] : undefined;
  }
  return select(use, []);
}
