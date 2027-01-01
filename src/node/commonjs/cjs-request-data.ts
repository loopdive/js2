// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Discover strings held in a table without running the requesting program.
 * Unknown keys select all own entries. The command still performs the lookup. */
import { memberName } from "./cjs-wrapper-names.js";
import { bindingScope, resolvesToSourceBinding, unwrittenBindingOf } from "../../ir/analysis/ast-scope.js";
import { ts } from "../../ts-api.js";
import { destructuredMember, importedId, requestInitializer } from "./cjs-request-builders.js";

export type ReadJson = (file: string, id: string) => string | undefined;
type Names = readonly string[];
type Key = Names | undefined;
type Values = (node: ts.Expression) => Names | undefined;
export const REQUEST_LIMIT = 64;

function initializer(node: ts.Expression) {
  return ts.isIdentifier(node) ? requestInitializer(node) : node;
}

function denseArray(node: ts.Expression | undefined): node is ts.ArrayLiteralExpression {
  return (
    !!node &&
    ts.isArrayLiteralExpression(node) &&
    node.elements.length <= REQUEST_LIMIT &&
    !node.elements.some((item) => ts.isSpreadElement(item) || ts.isOmittedExpression(item))
  );
}

/** Values that can reach the first parameter of an inline callback.
 * Only candidates are inferred. Neither the receiver nor the callback is executed. */
export function firstCallbackValues(
  use: ts.Identifier,
  param = unwrittenBindingOf(use),
): readonly ts.Expression[] | undefined {
  if (!param || !ts.isParameter(param) || param.dotDotDotToken || param.initializer) return;
  const fn = param.parent;
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== param) return;
  const call = fn.parent;
  if (!ts.isCallExpression(call) || call.arguments[0] !== fn || !ts.isPropertyAccessExpression(call.expression)) return;
  const owner = call.expression.expression;
  const method = call.expression.name.text;
  if (method === "forEach" || method === "map") {
    const array = initializer(owner);
    if (denseArray(array)) return array.elements;
  }
  if (method !== "then" || !ts.isCallExpression(owner) || !ts.isPropertyAccessExpression(owner.expression)) return;
  const { expression, name } = owner.expression;
  if (
    name.text === "resolve" &&
    ts.isIdentifier(expression) &&
    expression.text === "Promise" &&
    !resolvesToSourceBinding(expression) &&
    owner.arguments.length === 1 &&
    !ts.isSpreadElement(owner.arguments[0]!)
  )
    return owner.arguments;
}

/** A const for-of binding projects either the entire row or one slot of a tuple. */
function iteration(use: ts.Identifier) {
  const loop = bindingScope(use);
  if (!loop || !ts.isForOfStatement(loop) || loop.awaitModifier) return;
  const head = loop.initializer;
  if (!ts.isVariableDeclarationList(head) || !(head.flags & ts.NodeFlags.Const)) return;
  const pattern = head.declarations[0]?.name;
  if (!pattern) return;
  let index: number | undefined;
  if (ts.isArrayBindingPattern(pattern)) {
    index = pattern.elements.findIndex(
      (item) =>
        ts.isBindingElement(item) &&
        !item.dotDotDotToken &&
        !item.initializer &&
        ts.isIdentifier(item.name) &&
        item.name.text === use.text,
    );
    if (index < 0) return;
  } else if (!ts.isIdentifier(pattern)) return;
  const collection = initializer(loop.expression);
  if (!collection) return;
  if (denseArray(collection)) return rowsOf(collection, index);
  if (!ts.isNewExpression(collection) || !collection.arguments || collection.arguments.length > 1) return;
  const ctor = collection.expression;
  if (!ts.isIdentifier(ctor) || resolvesToSourceBinding(ctor) || (ctor.text !== "Map" && ctor.text !== "Set")) return;
  const map = ctor.text === "Map";
  if (map && (index === undefined || index > 1)) return;
  const initial = collection.arguments[0];
  const array = initial && initializer(initial);
  const items = !initial ? [] : denseArray(array) && rowsOf(array, index);
  if (!items) return;
  if (ts.isIdentifier(loop.expression)) {
    const scope = bindingScope(loop.expression);
    if (!scope) return;
    const visit = (node: ts.Node): true | undefined => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === (map ? "set" : "add") &&
        initializer(node.expression.expression) === collection
      ) {
        const value = node.arguments[map ? index! : 0];
        if (!value || node.arguments.some(ts.isSpreadElement) || items.length >= REQUEST_LIMIT) return true;
        if (map || index === undefined) items.push(value);
        else if (!appendRow(items, value, index)) return true;
      }
      return ts.forEachChild(node, visit);
    };
    if (visit(scope)) return;
  }
  return items;
}

/** Ignore a null sentinel only after an unconditional loop guard. A dynamic
 * import without this guard could actually request the package named "null". */
function skipsNull(use: ts.Identifier) {
  const loop = bindingScope(use);
  if (!loop || !ts.isForOfStatement(loop) || !ts.isBlock(loop.statement)) return false;
  const guard = loop.statement.statements[0];
  if (
    !guard ||
    !ts.isIfStatement(guard) ||
    guard.end > use.pos ||
    guard.elseStatement ||
    !ts.isContinueStatement(guard.thenStatement) ||
    guard.thenStatement.label
  )
    return false;
  const test = guard.expression;
  return (
    ts.isBinaryExpression(test) &&
    test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
    ts.isIdentifier(test.left) &&
    test.left.text === use.text &&
    test.right.kind === ts.SyntaxKind.NullKeyword
  );
}

function appendRow(items: ts.Expression[], row: ts.Expression, index: number, depth = 0): boolean {
  if (items.length >= REQUEST_LIMIT || depth >= REQUEST_LIMIT) return false;
  if (ts.isConditionalExpression(row))
    return appendRow(items, row.whenTrue, index, depth + 1) && appendRow(items, row.whenFalse, index, depth + 1);
  const tuple = initializer(row);
  if (!denseArray(tuple)) return false;
  const value = tuple.elements[index];
  if (!value) return false;
  items.push(value);
  return true;
}

function rowsOf(array: ts.ArrayLiteralExpression, index: number | undefined) {
  if (index === undefined) return [...array.elements];
  const items: ts.Expression[] = [];
  if (array.elements.every((row) => appendRow(items, row, index))) return items;
}

function parseArgument(call: ts.CallExpression) {
  const callee = initializer(call.expression);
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
  if (denseArray(node)) {
    for (const [index, item] of node.elements.entries()) items.set(String(index), item);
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
      const items = iteration(node);
      if (items)
        return collect(skipsNull(node) ? items.filter((item) => item.kind !== ts.SyntaxKind.NullKeyword) : items, keys);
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
    if (!keys[0]) return collect(items.values(), keys.slice(1));
    const selected = [];
    for (const key of keys[0]) {
      const item = items.get(key);
      if (!item) return;
      selected.push(item);
    }
    return collect(selected, keys.slice(1));
  }
  function collect(items: Iterable<ts.Expression>, keys: Key[]): Names | undefined {
    const result = new Set<string>();
    for (const item of items) {
      const names = keys.length ? select(item, keys) : values(item);
      if (!names) return;
      for (const value of names) result.add(value);
      if (result.size > REQUEST_LIMIT) return;
    }
    return result.size ? [...result] : undefined;
  }
  return select(use, []);
}
