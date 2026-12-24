// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) Which writes of a local a read of it may see. `term = 0; X[term]; term = Y[i]; X[term]` stores two kinds of
 * value into one name, and each read sees one of them.
 *
 * One walk in source order over the block of the declaration. Only a statement `v = …;` replaces what was written
 * before, and (#9049) a test that only a number passes empties it; any other write adds to it. A statement whose parts
 * may run in another order than they are written, or be left early (a loop, a `switch`, a `try`, a label), may let each
 * part and the code after it see every write inside.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { isRelationalOperator } from "./operand-admissibility.js";
import { isDeferred } from "./static-numeric-range.js";

/** The name a write stores into: the declaration's own, or the target of an assignment or an update. */
type Writes = ReadonlySet<ts.Identifier>;

/**
 * For a read of `local`, the names in `targets` and its own whose writes the read may see. (#9049) None where a test just
 * showed that the local holds a number: every write it could see stored one.
 * `names` tells the names of the local.
 */
export function reachingWrites(
  local: ts.VariableDeclaration & { readonly name: ts.Identifier },
  targets: readonly ts.Identifier[],
  names: (name: ts.Identifier) => boolean,
): (read: ts.Identifier) => Writes {
  const every: Writes = new Set([local.name, ...targets]);
  const code = ts.findAncestor(local, ownsCode);
  // A function that writes the local may run at any time.
  if (targets.some((target) => ts.findAncestor(target, ownsCode) !== code)) return () => every;
  const seen = new Map<ts.Identifier, Writes>();
  const writesIn = ({ pos, end }: ts.Node): ts.Identifier[] =>
    [...every].filter((target) => target.pos >= pos && target.end <= end);
  /** What code behind `node` sees if code before it saw `before`. */
  const visit = (node: ts.Node, before: Writes): Writes => {
    // Its code runs at another time.
    if (ownsCode(node)) return before;
    if (ts.isIdentifier(node)) {
      seen.set(node, before);
      return every.has(node) ? new Set([...before, node]) : before;
    }
    const test = testOf(node);
    if (runsOutOfOrder(node)) {
      const inside: Writes = new Set([...before, ...writesIn(node)]);
      ts.forEachChild(
        node,
        (part) => void visit(part, part === test?.whenTrue ? behind(test.condition, inside) : inside),
      );
      return inside;
    }
    if (test) {
      const tested = visit(test.condition, before);
      const arms = [visit(test.whenTrue, behind(test.condition, tested))];
      arms.push(test.whenFalse ? visit(test.whenFalse, tested) : tested);
      return new Set(arms.flatMap((arm) => [...arm]));
    }
    let after = before;
    ts.forEachChild(node, (part) => {
      after = visit(part, after);
    });
    const replaced = replacedBy(node);
    return replaced && every.has(replaced) ? new Set([replaced]) : after;
  };
  const behind = (condition: ts.Expression, tested: Writes): Writes =>
    writesIn(condition).length === 0 && showsNumber(condition, names) ? new Set() : tested;
  visit(blockOf(local), new Set());
  return (read) => seen.get(read) ?? every;
}

/** Every local is declared in a function or a static block. */
const ownsCode = (node: ts.Node): boolean => isDeferred(node) || ts.isClassStaticBlockDeclaration(node);

const runsOutOfOrder = (node: ts.Node): boolean =>
  ts.isIterationStatement(node, false) ||
  ts.isCaseBlock(node) ||
  ts.isTryStatement(node) ||
  ts.isLabeledStatement(node);

interface Test {
  readonly condition: ts.Expression;
  readonly whenTrue: ts.Node;
  readonly whenFalse?: ts.Node;
}

/** The condition `node` tests, and what runs or is evaluated next. */
function testOf(node: ts.Node): Test | undefined {
  if (ts.isIfStatement(node))
    return { condition: node.expression, whenTrue: node.thenStatement, whenFalse: node.elseStatement };
  if (ts.isConditionalExpression(node)) return node;
  if (ts.isWhileStatement(node)) return { condition: node.expression, whenTrue: node.statement };
  if (ts.isForStatement(node)) return node.condition && { condition: node.condition, whenTrue: node.statement };
  return ts.isBinaryExpression(node) && isConjunction(node)
    ? { condition: node.left, whenTrue: node.right }
    : undefined;
}

const isConjunction = ({ operatorToken }: ts.BinaryExpression): boolean =>
  operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;

/** Neither `undefined` nor NaN passes the condition for the variable `names` tells: `v`, `v < x`, `x >= v`. */
function showsNumber(condition: ts.Expression, names: (name: ts.Identifier) => boolean): boolean {
  const test = skipOuterExpressions(condition);
  if (ts.isIdentifier(test)) return names(test);
  if (!ts.isBinaryExpression(test)) return false;
  const operands = [test.left, test.right];
  if (isConjunction(test)) return operands.some((operand) => showsNumber(operand, names));
  if (!isRelationalOperator(test.operatorToken.kind)) return false;
  return operands.map(skipOuterExpressions).some((operand) => ts.isIdentifier(operand) && names(operand));
}

/** The name whose value the end of `node` surely replaces. */
function replacedBy(node: ts.Node): ts.Identifier | undefined {
  if (ts.isVariableDeclaration(node)) return node.initializer && ts.isIdentifier(node.name) ? node.name : undefined;
  if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return undefined;
  const { left, operatorToken } = node.expression;
  return operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(left) ? left : undefined;
}

function blockOf({ parent: list }: ts.VariableDeclaration): ts.Node {
  const isLexical = (list.flags & ts.NodeFlags.BlockScoped) !== 0;
  const statement = ts.isVariableStatement(list.parent) ? list.parent.parent : list.parent;
  return isLexical ? statement : enclosingFunctionBody(list)!;
}
