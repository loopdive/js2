// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10926) Whether a program reaches the `further` members of an object, also under the names that it hands it on as. */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { phase1PropertyName } from "../shared/property-key-fold.js";
import { outermostTransparent } from "../shared/transparent-expressions.js";
import { nodesOf } from "../shared/syntax-nodes.js";
import { isConstantDeclarationList } from "../shared/var-declaration-lists.js";
import { ts } from "../ts-api.js";
import { scopeOfVariable } from "./global-reads.js";
import { isAssignment, isMemberName, takenMember } from "./module-names.js";
import { memberOf } from "./named-members.js";

/** Calls that take the members of their argument, whatever their names. */
const WALK = /^(?:Object\.(?:keys|values|entries|assign|getOwnProperty\w+)|Reflect\.ownKeys)$/;

/** Calls that give their first argument as `this`, and that of a method of its own: `console.log.bind(console)`. */
const BINDS = /^(?:apply|bind|call)$/;

const isAccess = (node: ts.Node) => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

function searchOf(texts: readonly string[]) {
  const parsed = new Map<string, ts.SourceFile>();
  const parse = (text: string): ts.SourceFile => {
    const file = parsed.get(text) ?? ts.createSourceFile("file.ts", text, ts.ScriptTarget.Latest, true);
    parsed.set(text, file);
    return file;
  };
  return (word: string, is: (node: ts.Node) => boolean): readonly ts.Node[] =>
    texts.filter((text) => text.includes(word)).flatMap((text) => nodesOf(parse(text), is));
}

const nameIs = (name: ts.Node | undefined, text: string): boolean =>
  name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === text;

/** A computed key may name a string constant in its own scope. */
function keyOf(expression: ts.Expression): string | null {
  const key = skipOuterExpressions(expression);
  if (ts.isStringLiteralLike(key)) return key.text;
  if (!ts.isIdentifier(key)) return null;
  const scope = scopeOfVariable(key);
  if (ts.isSourceFile(scope) || ts.isBlock(scope))
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement) || !isConstantDeclarationList(statement.declarationList)) continue;
      for (const { name, initializer } of statement.declarationList.declarations)
        if (nameIs(name, key.text) && initializer && ts.isStringLiteralLike(initializer)) return initializer.text;
    }
  return null;
}

const accessKey = (node: ts.Node) =>
  ts.isElementAccessExpression(node) ? keyOf(node.argumentExpression) : memberOf(node);

const propertyKey = (name: ts.PropertyName) =>
  ts.isComputedPropertyName(name) ? keyOf(name.expression) : phase1PropertyName(name);

/** The expression that has the value of `node` too: `(node as T) || {}`. */
function outermostValue(node: ts.Node): ts.Node {
  const { parent } = node;
  const isChosen =
    (ts.isConditionalExpression(parent) && parent.condition !== node) ||
    (ts.isBinaryExpression(parent) && /^(?:\|\||&&|\?\?)$/.test(parent.operatorToken.getText()));
  const outer = isChosen ? parent : ts.isExpression(node) ? outermostTransparent(node) : node;
  return outer === node ? node : outermostValue(outer);
}

/**
 * Whether the program of `texts` reads one of the `further` members of the object that `reads` are, or its members by
 * names that only the running program knows. It follows the object into variables, properties and parameters. Properties
 * and functions are told apart by their names alone, so that one too many may count.
 */
export function usesFurther(
  reads: readonly ts.Node[],
  further: ReadonlySet<string>,
  texts: readonly string[],
): boolean {
  const search = searchOf(texts);
  const held = new Set(reads);
  const followed = new Set<string>();
  const properties = new Set<string | null>();
  const scopes = new Map<string, Set<ts.Node>>();

  const followVariable = (name: ts.Identifier): void => {
    const scope = scopeOfVariable(name);
    const known = scopes.get(name.text) ?? new Set();
    if (known.has(scope)) return;
    scopes.set(name.text, known.add(scope));
    for (const node of nodesOf(scope, ts.isIdentifier))
      if (node.text === name.text && node !== name && !isMemberName(node)) held.add(node);
  };
  // A computed store with no known key can reach any later member read.
  const followProperty = (key: string | null): void => {
    if (properties.has(key) || properties.has(null)) return;
    properties.add(key);
    const isRead = (node: ts.Node): boolean =>
      key === null
        ? isAccess(node) || ts.isBindingElement(node)
        : (ts.isBindingElement(node) ? takenMember(node) : accessKey(node)) === key;
    search(key ?? "", isRead).forEach((node) => held.add(node));
  };
  const followArgument = (
    { expression, arguments: given }: ts.CallExpression | ts.NewExpression,
    node: ts.Node,
  ): void => {
    const callee = skipOuterExpressions(expression);
    const name = ts.isIdentifier(callee) ? callee.text : accessKey(callee);
    const at = given!.indexOf(node as ts.Expression);
    const key = `${name}(${at})`;
    if (!name || BINDS.test(name) || followed.has(key)) return;
    followed.add(key);
    for (const made of search(name, ts.isFunctionLike) as readonly ts.SignatureDeclaration[]) {
      const parameter = made.parameters[at];
      const named = ts.isConstructorDeclaration(made) ? made.parent : made;
      if (parameter && nameIs(ts.getNameOfDeclaration(named), name)) held.add(parameter);
    }
  };
  /** Follows the object into `target`. Answers whether that takes a further member of it. */
  const store = (target: ts.Node): boolean => {
    if (ts.isIdentifier(target)) followVariable(target);
    else if (ts.isObjectBindingPattern(target))
      return target.elements.some((part) => part.dotDotDotToken || further.has(takenMember(part) ?? ""));
    else if (isAccess(target)) followProperty(accessKey(target) ?? null);
    return false;
  };
  const isFurther = (read: ts.Node): boolean => {
    if (ts.isBindingElement(read) || ts.isParameter(read)) return store(read.name);
    const node = outermostValue(read);
    const { parent } = node;
    if (isAccess(parent) && parent.expression === node) {
      const key = accessKey(parent);
      return key == null || further.has(key);
    }
    if (ts.isForInStatement(parent) || ts.isSpreadAssignment(parent)) return true;
    if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.initializer === node)
      return store(parent.name);
    if (isAssignment(parent) && parent.right === node) return store(parent.left);
    if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))
      followProperty(propertyKey(parent.name));
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression !== node) {
      if (WALK.test(parent.expression.getText())) return true;
      followArgument(parent, node);
    }
    return false;
  };
  // What is followed adds to `held` while this goes through it.
  for (const read of held) if (isFurther(read)) return true;
  return false;
}
