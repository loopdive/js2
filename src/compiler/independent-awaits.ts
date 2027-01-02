// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) `const a = await f(); const b = await g();`, where `g()` could start before `f()` is done as far as the names
// tell. Whether a call relies on something another one changed is not asked, so this is a hint for the author.
import { listUnder } from "../shared/contracts/list-under.js";
import { isStoreTarget, skipOuterExpressions } from "../shared/binding-writes.js";
import { anyNode } from "../shared/identifier-positions.js";
import { isResourceDeclarationList } from "../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../ts-api.js";

export interface Wait {
  readonly statement: ts.VariableStatement;
  readonly name: ts.BindingName;
  /** What is waited for. */
  readonly operand: ts.Expression;
}

const isCall = (node: ts.Node): boolean => ts.isCallExpression(node) || ts.isNewExpression(node);
const stores = (node: ts.Node): boolean => ts.isExpression(node) && isStoreTarget(node);

/** `const name = await call()`. A wait without a name is there for what it does, so its place matters. */
function waitOf(statement: ts.Statement): Wait | undefined {
  if (!ts.isVariableStatement(statement) || statement.modifiers?.length) return undefined;
  const { declarationList } = statement;
  if (declarationList.declarations.length !== 1 || isResourceDeclarationList(declarationList)) return undefined;
  const { name, initializer } = declarationList.declarations[0]!;
  const value = initializer && skipOuterExpressions(initializer);
  if (!value || !ts.isAwaitExpression(value)) return undefined;
  const { expression: operand } = value;
  return anyNode(operand, isCall) && !anyNode(operand, stores) ? { statement, name, operand } : undefined;
}

type Names = ReadonlySet<string>;
const namesIn = (node: ts.Node, into = new Set<string>()): Names => {
  if (ts.isIdentifier(node)) into.add(node.text);
  forEachChild(node, (child) => void namesIn(child, into));
  return into;
};

/** The names in each function and class of `source`, by the name it has or is stored under. */
function namesByFunction(source: ts.SourceFile): ReadonlyMap<string, readonly Names[]> {
  const found = new Map<string, Names[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) {
      const holder = node.name ?? ts.getNameOfDeclaration(node.parent as ts.Declaration);
      if (holder && "text" in holder) listUnder(found, holder.text, namesIn(node));
    }
    forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The names that `operand` uses, also by the functions of its file that it may call. */
function namesReached(operand: ts.Expression, functions: ReadonlyMap<string, readonly Names[]>): Names {
  const reached = new Set(namesIn(operand));
  for (const name of reached) for (const names of functions.get(name) ?? []) names.forEach((each) => reached.add(each));
  return reached;
}

/** The groups of two or more waits in a row, none of which uses a name that an earlier one of its group gives. */
export function independentAwaits(source: ts.SourceFile): readonly (readonly Wait[])[] {
  const groups: Wait[][] = [];
  let functions: ReturnType<typeof namesByFunction> | undefined;
  /** The same call twice asks for the next of something, as `reader.read()` does. */
  const isIndependent = ({ operand }: Wait, earlier: readonly Wait[]): boolean => {
    if (earlier.length === 0) return true;
    const used = namesReached(operand, (functions ??= namesByFunction(source)));
    return earlier.every(
      (wait) =>
        wait.operand.getText() !== operand.getText() && [...namesIn(wait.name)].every((name) => !used.has(name)),
    );
  };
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
