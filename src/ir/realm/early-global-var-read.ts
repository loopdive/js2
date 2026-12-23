// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isNonReferenceName, isPlainAssignmentTarget } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { moduleInitBindings } from "../modules/module-init-vars.js";
import { STANDALONE_GLOBAL_NAMES } from "../program/builtin-prototype-keys.js";

/** `var undefined` holds what the global does. */
const BUILTIN_NAMES: ReadonlySet<string> = new Set(STANDALONE_GLOBAL_NAMES.filter((name) => name !== "undefined"));

const CONDITIONAL_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Whether `node` is a loop over values the source lists, so its head stores one. */
const loopsOverElements = (node: ts.Node): boolean =>
  ts.isForOfStatement(node) &&
  ts.isArrayLiteralExpression(node.expression) &&
  node.expression.elements.some((element) => !ts.isSpreadElement(element));

/** Whether code after `node` can run although a part of `node` did not. */
const mayRunInPart = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) ||
  ts.isClassLike(node) ||
  ts.isIfStatement(node) ||
  (ts.isIterationStatement(node, false) && !loopsOverElements(node)) ||
  ts.isSwitchStatement(node) ||
  ts.isTryStatement(node) ||
  ts.isLabeledStatement(node) ||
  ts.isConditionalExpression(node) ||
  ts.isOptionalChain(node) ||
  (ts.isBinaryExpression(node) && CONDITIONAL_OPERATORS.has(node.operatorToken.kind));

/** A stored value before the target it goes to, but a function after it: its body runs later. */
const inOrder = (value: ts.Expression, target: ts.Node): readonly ts.Node[] =>
  ts.isFunctionLike(value) ? [target, value] : [value, target];

/** The children of `node` in the order they are evaluated in. */
function evaluationOrder(node: ts.Node): readonly ts.Node[] {
  if (ts.isBinaryExpression(node) && isPlainAssignmentTarget(node.left)) return inOrder(node.right, node.left);
  if (ts.isVariableDeclaration(node)) return node.initializer ? inOrder(node.initializer, node.name) : [node.name];
  if (ts.isForInStatement(node) || ts.isForOfStatement(node))
    return [node.expression, node.initializer, node.statement];
  const children: ts.Node[] = [];
  ts.forEachChild(node, (child) => void children.push(child));
  return children;
}

/** The `var`s of `scripts` whose name is a global of the realm, by name: the declarations that store a value. */
function varsOfRealmGlobals(scripts: readonly ts.SourceFile[]): ReadonlyMap<string, ReadonlySet<ts.Identifier>> {
  const vars = new Map<string, Set<ts.Identifier>>();
  const statements = scripts.flatMap((script) => [...script.statements]);
  for (const statement of statements)
    for (const binding of moduleInitBindings(statement, "with-for-in-of-heads")) {
      if (!("name" in binding) || !BUILTIN_NAMES.has(binding.name.text)) continue;
      const declaration = ts.findAncestor(binding.name, ts.isVariableDeclaration)!;
      if (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) continue;
      const storing = vars.get(binding.name.text) ?? new Set();
      const loop = declaration.parent.parent;
      if (declaration.initializer || ts.isForInStatement(loop) || ts.isForOfStatement(loop)) storing.add(binding.name);
      vars.set(binding.name.text, storing);
    }
  // A function of the name is its value from the start.
  for (const statement of statements)
    if (ts.isFunctionDeclaration(statement) && statement.name) vars.delete(statement.name.text);
  return vars;
}

/**
 * (#8718) Finds a read of a global of the realm that one of `scripts` declares with `var`, where the program may not
 * have stored a value yet. The declaration leaves the property as it is (CreateGlobalVarBinding), so the read answers
 * the built-in; this path gives a script `var` a home of its own, which is `undefined` until then.
 *
 * The answer takes the code to look at: `declaration`, which may be called before any statement runs, or without one the
 * top level of all `sources`, each in the order it is evaluated in. So a unit is asked about before it is lowered. A
 * function whose body is the abort (`aborted`) reads nothing.
 */
export function earlyGlobalVarReads(
  scripts: readonly ts.SourceFile[],
  sources: readonly ts.SourceFile[],
): (
  declaration: ts.FunctionLikeDeclaration | undefined,
  aborted: (fn: ts.FunctionLikeDeclaration) => boolean,
) => ts.Identifier | undefined {
  const vars = varsOfRealmGlobals(scripts);
  if (vars.size === 0) return () => undefined;
  const stores = (name: ts.Identifier): boolean =>
    vars.get(name.text)!.has(name) || isPlainAssignmentTarget(name) || isAssignedByPatternOrForOfHead(name);
  return (declaration, aborted) => {
    /** The first early read in `nodes`; `stored` holds the names with a value before it, and after it those they store. */
    const visit = (nodes: readonly ts.Node[], stored: Set<string>): ts.Identifier | undefined => {
      for (const node of nodes) {
        if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) continue;
        if (ts.isFunctionLike(node) && aborted(node as ts.FunctionLikeDeclaration)) continue;
        if (ts.isIdentifier(node)) {
          if (!vars.has(node.text) || stored.has(node.text) || resolvesBelowScript(node)) continue;
          if (stores(node)) stored.add(node.text);
          else if (!isNonReferenceName(node)) return node;
          continue;
        }
        const known = ts.isFunctionDeclaration(node)
          ? new Set<string>()
          : mayRunInPart(node)
            ? new Set(stored)
            : stored;
        const read = visit(evaluationOrder(node), known);
        if (read) return read;
      }
      return undefined;
    };
    if (declaration) return visit([declaration], new Set());
    return sources
      .map(({ statements }) =>
        visit(
          statements.filter((node) => !ts.isFunctionDeclaration(node)),
          new Set(),
        ),
      )
      .find((read) => read !== undefined);
  };
}
