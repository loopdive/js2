// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Functions that may supply a module name. This analysis only adds candidates.
 * The caller still evaluates the property access and dispatches on the actual string. */
import { isWrapperName, memberName, requireCall, wrapperNames } from "./cjs-wrapper-names.js";
import {
  bindingScope,
  bindsBelow,
  isInitializedAt,
  lexicalVariableDeclarationOf,
  resolvesToSourceBinding,
} from "../../ir/analysis/ast-scope.js";
import { elementMember, namedElements, specifierOf } from "../library/module-statements.js";
import { ts } from "../../ts-api.js";

export const globalName = (node: ts.Expression, name: string) =>
  ts.isIdentifier(node) && node.text === name && !resolvesToSourceBinding(node);

export function requestInitializer(use: ts.Identifier) {
  const declaration = lexicalVariableDeclarationOf(use);
  if (!declaration || (declaration.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return;
  // Hoisted functions can see a later initialization. This is only a possible
  // value. The original access still performs its temporal-dead-zone check.
  if (isInitializedAt(declaration, use) || ts.findAncestor(use, ts.isFunctionDeclaration))
    return declaration.initializer;
}

/** Recognize a direct require without evaluating the imported module. */
export function importedId(expression: ts.Expression): string | undefined {
  const call = ts.isIdentifier(expression) ? requestInitializer(expression) : expression;
  if (!call || !ts.isCallExpression(call)) return;
  const source = call.getSourceFile();
  if (!isWrapperName(call.expression, "require", source) || wrapperNames(source).replaced.has("require")) return;
  return requireCall(call.expression)?.specifier;
}

/** Follow only const aliases. A cycle through hoisted functions has no proven value. */
function origin(value: ts.Expression) {
  for (let depth = 0; depth < 32; depth++) {
    const next = ts.isParenthesizedExpression(value)
      ? value.expression
      : ts.isIdentifier(value)
        ? requestInitializer(value)
        : undefined;
    if (!next) break;
    value = next;
  }
  return value;
}

function propertyName(name: ts.PropertyName) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
}

export function destructuredMember(use: ts.Identifier) {
  const scope = bindingScope(use);
  if (!scope || !(ts.isSourceFile(scope) || ts.isBlock(scope))) return;
  for (const statement of scope.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isObjectBindingPattern(name) || !initializer) continue;
      for (const item of name.elements) {
        if (item.initializer || item.dotDotDotToken || !ts.isIdentifier(item.name) || item.name.text !== use.text)
          continue;
        const key = propertyName(item.propertyName ?? item.name);
        if (key !== undefined) return { object: origin(initializer), key };
      }
    }
  }
}

export type Builder = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;

function access(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

function moduleExports(value: ts.Node, file: ts.SourceFile) {
  return access(value) && memberName(value) === "exports" && isWrapperName(value.expression, "module", file);
}

type Write = { owner: ts.Expression; value: ts.Node };
type Writes = Map<string, Write[]>;
const writes = new WeakMap<ts.SourceFile, Writes>();

/** Index property assignments once per source. A later assignment can run before
 * a call in a closure, and an earlier one can still be visible through an alias. */
function assignments(source: ts.SourceFile) {
  const known = writes.get(source);
  if (known) return known;
  const found: Writes = new Map();
  function record(owner: ts.Expression, key: string | undefined, value: ts.Node) {
    if (key === undefined) return;
    const list = found.get(key) ?? [];
    list.push({ owner, value });
    found.set(key, list);
  }
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && access(node.left))
      record(node.left.expression, memberName(node.left), node.right);
    if (ts.isCallExpression(node) && access(node.expression)) {
      const object = node.expression.expression;
      const [owner, key, descriptor] = node.arguments;
      if (owner && ts.isIdentifier(object) && object.text === "Object" && !resolvesToSourceBinding(object)) {
        const method = memberName(node.expression);
        if (method === "assign")
          for (const arg of node.arguments.slice(1))
            for (const [name, value] of properties(arg)) record(owner, name, value);
        if (method === "defineProperty" && key && ts.isStringLiteralLike(key) && descriptor)
          for (const [name, value] of properties(descriptor)) if (name === "value") record(owner, key.text, value);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  writes.set(source, found);
  return found;
}

function* properties(value: ts.Node): Generator<[string, ts.Node]> {
  const object = ts.isIdentifier(value) ? origin(value) : value;
  if (!ts.isObjectLiteralExpression(object)) return;
  for (const part of object.properties) {
    if (!part.name) continue;
    const name = propertyName(part.name);
    if (name === undefined) continue;
    if (ts.isPropertyAssignment(part)) yield [name, part.initializer];
    if (ts.isShorthandPropertyAssignment(part)) yield [name, part.name];
    if (ts.isMethodDeclaration(part)) yield [name, part];
  }
}

/** Enumerate the same assignments for exported loaders and request builders.
 * A builder lookup needs only the requested member of the index. */
export function* commonJsValues(
  source: ts.SourceFile,
  pick?: { key?: string },
): Generator<[string | undefined, ts.Node]> {
  const index = assignments(source);
  for (const { owner, value } of index.get("exports") ?? []) {
    if (!isWrapperName(owner, "module", source)) continue;
    if (!pick || pick.key === undefined) yield [undefined, value];
    if (!pick || pick.key !== undefined)
      for (const part of properties(value)) if (!pick || part[0] === pick.key) yield part;
  }
  if (pick && pick.key === undefined) return;
  const rows = pick?.key !== undefined ? [[pick.key, index.get(pick.key) ?? []] as const] : index;
  for (const [name, writes] of rows)
    for (const { owner, value } of writes)
      if (moduleExports(owner, source) || isWrapperName(owner, "exports", source)) yield [name, value];
}

export function* localFunctions(value: ts.Node, seen = new Set<ts.Node>()): Generator<Builder> {
  if (seen.size >= 64 || seen.has(value)) return;
  seen.add(value);
  if (ts.isParenthesizedExpression(value)) yield* localFunctions(value.expression, seen);
  else if (ts.isConditionalExpression(value)) {
    yield* localFunctions(value.whenTrue, seen);
    yield* localFunctions(value.whenFalse, seen);
  } else if (ts.isFunctionExpression(value) || ts.isArrowFunction(value) || ts.isMethodDeclaration(value)) yield value;
  else if (ts.isIdentifier(value)) {
    const init = requestInitializer(value);
    if (init) yield* localFunctions(init, seen);
    else {
      const source = value.getSourceFile();
      if (bindsBelow(value, source)) return;
      for (const statement of source.statements)
        if (ts.isFunctionDeclaration(statement) && statement.name?.text === value.text) yield statement;
    }
  }
}

export interface BuilderContext {
  readonly resolve: (file: string, id: string, directories?: string[]) => string | undefined;
  readonly source: (file: string, id: string) => ts.SourceFile | undefined;
}

/** Follow the original receiver even when a caller stores just the method. */
export function requestReceiver(callee: ts.Expression) {
  const value = origin(callee);
  const ref = ts.isIdentifier(value) ? destructuredMember(value) : undefined;
  const key = ref?.key ?? memberName(value);
  if (access(value) && key === undefined) return;
  const object = ref?.object ?? (access(value) ? origin(value.expression) : value);
  return { object, key };
}

/** Default imports of local CommonJS files receive module.exports. Only inspect
 * paths for which URL and require resolution see the same file name. */
function builderId(receiver: ts.Expression) {
  const required = importedId(receiver);
  if (required || !ts.isIdentifier(receiver)) return required;
  const source = receiver.getSourceFile();
  if (!ts.isExternalModule(source) || bindsBelow(receiver, source)) return;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const id = specifierOf(statement);
    if (!/^\.{1,2}\/[^%?#\\\0\r\n\t]+\.c?js$/.test(id)) continue;
    if (
      statement.importClause?.name?.text === receiver.text ||
      namedElements(statement).some(
        (item) => !item.isTypeOnly && elementMember(item) === "default" && item.name.text === receiver.text,
      )
    )
      return id;
  }
}

export function* requestBuilders(callee: ts.Expression, context: BuilderContext) {
  const receiver = requestReceiver(callee);
  if (!receiver) return;
  const { object, key } = receiver;
  const source = callee.getSourceFile();
  const id = builderId(object);
  if (id) {
    const module = context.source(source.fileName, id);
    if (!module) return;
    for (const [, item] of commonJsValues(module, { key })) yield* localFunctions(item);
  } else if (ts.isObjectLiteralExpression(object) && key !== undefined) {
    for (const [name, part] of properties(object)) if (name === key) yield* localFunctions(part);
  } else {
    if (ts.isIdentifier(callee)) yield* localFunctions(callee);
    return;
  }
  if (key === undefined) return;
  for (const { owner, value } of assignments(source).get(key) ?? []) {
    const receiver = origin(owner);
    if (receiver !== object) {
      const other = id && builderId(receiver);
      if (!other) continue;
      if (other !== id) {
        const target = context.resolve(source.fileName, other);
        if (!target || target !== context.resolve(source.fileName, id!)) continue;
      }
    }
    yield* localFunctions(value);
  }
}
