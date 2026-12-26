// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) `const a = await f(); const b = await g();`, where `g()` could start before `f()` is done as far as the names
// tell. Whether a call relies on something another one changed is not asked, so this is a hint for the author.
import { skipOuterExpressions } from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";

export interface Wait {
  readonly statement: ts.VariableStatement;
  readonly name: ts.BindingName;
  /** What is waited for. */
  readonly operand: ts.Expression;
}

const contains = (node: ts.Node, isWanted: (node: ts.Node) => boolean): boolean =>
  isWanted(node) || forEachChild(node, (child) => contains(child, isWanted)) === true;

const isCall = (node: ts.Node): boolean => ts.isCallExpression(node) || ts.isNewExpression(node);

/** `const name = await call()`. A wait without a name is there for what it does, so its place matters. */
function waitOf(statement: ts.Statement): Wait | undefined {
  if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) return undefined;
  const { name, initializer } = statement.declarationList.declarations[0]!;
  const value = initializer && skipOuterExpressions(initializer);
  if (!value || !ts.isAwaitExpression(value) || !contains(value.expression, isCall)) return undefined;
  return { statement, name, operand: value.expression };
}

const namesIn = (node: ts.Node, into = new Set<string>()): ReadonlySet<string> => {
  if (ts.isIdentifier(node)) into.add(node.text);
  forEachChild(node, (child) => void namesIn(child, into));
  return into;
};

/** The same call twice asks for the next of something, as `reader.read()` does. */
function isIndependent({ operand }: Wait, earlier: readonly Wait[]): boolean {
  const used = namesIn(operand);
  return earlier.every(
    (wait) => wait.operand.getText() !== operand.getText() && [...namesIn(wait.name)].every((name) => !used.has(name)),
  );
}

/** The groups of two or more waits in a row, none of which uses a name that an earlier one of its group gives. */
export function independentAwaits(source: ts.SourceFile): readonly (readonly Wait[])[] {
  const groups: Wait[][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isBlock(node) || ts.isSourceFile(node) || ts.isCaseOrDefaultClause(node)) {
      let group: Wait[] = [];
      for (const statement of node.statements) {
        const wait = waitOf(statement);
        if (wait && isIndependent(wait, group)) group.push(wait);
        else group = wait ? [wait] : [];
        if (group.length === 2) groups.push(group);
      }
    }
    forEachChild(node, visit);
  };
  visit(source);
  return groups;
}
