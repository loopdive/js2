// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) Which writes of a local a read of it may see. `term = 0; X[term]; term = Y[i]; X[term]` stores two kinds of
 * value into one name, and each read sees one of them.
 *
 * One walk in source order over the block of the declaration. Only a statement `v = …;` replaces what was written
 * before; any other write adds to it. A statement whose parts may run in another order than they are written, or be left
 * early (a loop, a `switch`, a `try`, a label), may let each part and the code after it see every write inside.
 */
import { ts } from "../../ts-api.js";
import { enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { isDeferred } from "./static-numeric-range.js";

/** The name a write stores into: the declaration's own, or the target of an assignment or an update. */
type Writes = ReadonlySet<ts.Identifier>;

/** For a read of `local`, the names in `targets` and its own whose writes the read may see. */
export function reachingWrites(
  local: ts.VariableDeclaration & { readonly name: ts.Identifier },
  targets: readonly ts.Identifier[],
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
    if (ts.isIfStatement(node)) {
      const tested = visit(node.expression, before);
      const arms = [node.thenStatement, node.elseStatement].map((arm) => (arm ? visit(arm, tested) : tested));
      return new Set(arms.flatMap((arm) => [...arm]));
    }
    if (runsOutOfOrder(node)) {
      const inside: Writes = new Set([...before, ...writesIn(node)]);
      ts.forEachChild(node, (part) => void visit(part, inside));
      return inside;
    }
    let after = before;
    ts.forEachChild(node, (part) => {
      after = visit(part, after);
    });
    const replaced = replacedBy(node);
    return replaced && every.has(replaced) ? new Set([replaced]) : after;
  };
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
