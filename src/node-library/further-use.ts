// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10926) Whether a program reaches the `further` members of an object, also under the names that it hands it on as. */
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { outermostTransparent } from "../shared/transparent-expressions.js";
import { ts } from "../ts-api.js";
import { scopeOfVariable } from "./global-reads.js";
import { isAssignment, isMemberName } from "./module-names.js";

/** Calls that take the members of their argument, whatever their names. */
const WALK = /^(?:Object\.(?:keys|values|entries|assign|getOwnProperty\w+)|Reflect\.ownKeys)$/;

/** Calls that give their first argument as `this`, and that of a method of its own: `console.log.bind(console)`. */
const BINDS = /^(?:apply|bind|call)$/;

/** Gives a visitor every node of the files that have `word`. */
type Search = (word: string, visit: (node: ts.Node) => void) => void;

function searchOf(texts: readonly string[]): Search {
  const parsed = new Map<string, ts.SourceFile>();
  return (word, visit) => {
    const walk = (node: ts.Node): void => {
      visit(node);
      ts.forEachChild(node, walk);
    };
    for (const text of texts) {
      if (!text.includes(word)) continue;
      if (!parsed.has(text)) parsed.set(text, ts.createSourceFile("file.ts", text, ts.ScriptTarget.Latest, true));
      walk(parsed.get(text)!);
    }
  };
}

const nameIs = (name: ts.Node | undefined, text: string): boolean =>
  name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === text;

/** The expression that has the value of `node` too: `(node as T) || {}`. */
function outermostValue(node: ts.Node): ts.Node {
  const { parent } = node;
  const isChosen =
    (ts.isConditionalExpression(parent) && parent.condition !== node) ||
    (ts.isBinaryExpression(parent) && /^(?:\|\||&&|\?\?)$/.test(parent.operatorToken.getText()));
  return isChosen
    ? outermostValue(parent)
    : ts.isExpression(node) && outermostTransparent(node) !== node
      ? outermostValue(outermostTransparent(node))
      : node;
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
  const scopes = new Map<string, Set<ts.Node>>();

  const followVariable = (name: ts.Identifier): void => {
    const scope = scopeOfVariable(name);
    const known = scopes.get(name.text) ?? new Set();
    if (known.has(scope)) return;
    scopes.set(name.text, known.add(scope));
    const visit = (node: ts.Node): void => {
      if (nameIs(node, name.text) && node !== name && !isMemberName(node as ts.Identifier)) held.add(node);
      ts.forEachChild(node, visit);
    };
    visit(scope);
  };
  const followProperty = (name: string): void => {
    if (followed.has(name)) return;
    followed.add(name);
    search(name, (node) => {
      const key = ts.isPropertyAccessExpression(node)
        ? node.name
        : ts.isBindingElement(node)
          ? (node.propertyName ?? node.name)
          : undefined;
      if (nameIs(key, name)) held.add(node);
    });
  };
  const followArgument = (
    { expression, arguments: given }: ts.CallExpression | ts.NewExpression,
    node: ts.Node,
  ): void => {
    const callee = skipOuterExpressions(expression);
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
    const at = given!.indexOf(node as ts.Expression);
    const key = `${name}(${at})`;
    if (!name || BINDS.test(name) || followed.has(key)) return;
    followed.add(key);
    search(name, (made) => {
      const owner = ts.isConstructorDeclaration(made) ? made.parent : made;
      const parameter =
        ts.isFunctionLike(made) &&
        nameIs(ts.getNameOfDeclaration(owner as ts.Declaration), name) &&
        made.parameters[at];
      if (parameter) store(parameter.name);
    });
  };
  /** Follows the object into `target`. Answers whether that takes a further member of it. */
  const store = (target: ts.Node): boolean => {
    if (ts.isIdentifier(target)) followVariable(target);
    else if (ts.isPropertyAccessExpression(target)) followProperty(target.name.text);
    else if (ts.isObjectBindingPattern(target))
      return target.elements.some(
        ({ dotDotDotToken, propertyName, name }) => dotDotDotToken || further.has((propertyName ?? name).getText()),
      );
    return false;
  };
  const isFurther = (read: ts.Node): boolean => {
    if (ts.isBindingElement(read)) return store(read.name);
    const node = outermostValue(read);
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent)) return further.has(parent.name.text);
    if (ts.isElementAccessExpression(parent) && parent.expression === node)
      return !ts.isStringLiteralLike(parent.argumentExpression) || further.has(parent.argumentExpression.text);
    if (ts.isForInStatement(parent) || ts.isSpreadAssignment(parent)) return true;
    if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.initializer === node)
      return store(parent.name);
    if (isAssignment(parent) && parent.right === node) return store(parent.left);
    if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent) || ts.isPropertyDeclaration(parent))
      followProperty(parent.name.getText());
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
