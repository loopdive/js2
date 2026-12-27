// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { joinMethodCandidates, methodIds } from "../../shared/contracts/method-candidates.js";
import { ts } from "../../ts-api.js";

/** A call tests its candidates one after the other. With more of them the dispatcher is as good. */
const MOST_CANDIDATES = 5;

interface Method {
  /** The function whose prototype has the method. */
  readonly owner: string;
  readonly id: string;
}

const sources = new WeakMap<ts.SourceFile, WeakMap<ts.Node, string>>();

/** Source hints select a candidate. Only the identity of the actual closure can authorize its direct entry. */
export function prototypeMethodCandidate(node: ts.Node): string | undefined {
  if (node.pos < 0 || !node.parent) return;
  const source = node.getSourceFile();
  let selected = sources.get(source);
  if (!selected) {
    selected = collect(source);
    sources.set(source, selected);
  }
  return selected.get(node);
}

/** The names of a list that hold the prototype of a function, by its owner name. */
type Aliases = ReadonlyMap<string, string>;

function collect(source: ts.SourceFile): WeakMap<ts.Node, string> {
  const expressions = new Map<ts.FunctionExpression, Method>();
  const byKey = new Map<string, Method[]>();
  const result = new WeakMap<ts.Node, string>();
  const idOf = methodIds(source.fileName);
  const aliasesOf = new Map<StatementList, Aliases>();
  const ownerName = ownerNames();
  for (const list of statementLists(source)) {
    const ownerOf = (name: string): string => ownerName(name, list);
    const aliases = new Map(list.outer && aliasesOf.get(list.outer));
    aliasesOf.set(list, aliases);
    for (const statement of list.statements) {
      collectAliases(statement, ownerOf, aliases);
      const set = prototypeStore(statement, ownerOf, aliases);
      if (!set) continue;
      const { owner, key, fn } = set;
      const method = { owner, id: idOf(`${owner}.${key}`) };
      expressions.set(fn, method);
      const methods = byKey.get(key) ?? [];
      methods.push(method);
      byKey.set(key, methods);
    }
  }
  if (!expressions.size) return result;
  const used = new Set<Method>();
  function visit(n: ts.Node, method?: Method): void {
    if (ts.isFunctionExpression(n)) method = expressions.get(n);
    else if (ts.isFunctionLike(n) && !ts.isArrowFunction(n)) method = undefined;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const access = n.expression;
      const candidates = byKey.get(access.name.text);
      if (candidates) {
        const own =
          method && access.expression.kind === ts.SyntaxKind.ThisKeyword
            ? candidates.filter((row) => row.owner === method.owner)
            : [];
        const list = own.length ? own : candidates;
        if (list.length <= MOST_CANDIDATES) {
          result.set(access, joinMethodCandidates(list.map((row) => row.id)));
          for (const row of list) used.add(row);
        }
      }
    }
    ts.forEachChild(n, (child) => visit(child, method));
  }
  visit(source);
  for (const [fn, row] of expressions) if (used.has(row)) result.set(fn, row.id);
  return result;
}

/** (#9895) A minifier gives many functions one name, so the second list that uses a name has a number behind it. */
function ownerNames(): (name: string, list: StatementList) => string {
  const listsUsing = new Map<string, StatementList[]>();
  return (name, list) => {
    const lists = listsUsing.get(name) ?? [];
    if (!lists.includes(list)) listsUsing.set(name, lists.concat(list));
    const earlier = lists.includes(list) ? lists.indexOf(list) : lists.length;
    return earlier ? `${name}~${earlier}` : name;
  };
}

type OwnerOf = (name: string) => string;

/** The owner whose prototype an expression is. */
function prototype(expr: ts.Expression, ownerOf: OwnerOf, aliases: Aliases): string | undefined {
  if (ts.isPropertyAccessExpression(expr) && expr.name.text === "prototype" && ts.isIdentifier(expr.expression))
    return ownerOf(expr.expression.text);
  return ts.isIdentifier(expr) ? aliases.get(expr.text) : undefined;
}

/** `var pp = Parser.prototype`. */
function collectAliases(statement: ts.Statement, ownerOf: OwnerOf, aliases: Map<string, string>): void {
  if (!ts.isVariableStatement(statement)) return;
  for (const d of statement.declarationList.declarations) {
    if (!ts.isIdentifier(d.name)) continue;
    const owner = d.initializer && prototype(d.initializer, ownerOf, aliases);
    if (owner) aliases.set(d.name.text, owner);
    else aliases.delete(d.name.text);
  }
}

/** `Parser.prototype.next = function () {}`, or through an alias. */
function prototypeStore(statement: ts.Statement, ownerOf: OwnerOf, aliases: Aliases) {
  if (!ts.isExpressionStatement(statement)) return;
  const set = statement.expression;
  if (
    !ts.isBinaryExpression(set) ||
    set.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    !ts.isPropertyAccessExpression(set.left) ||
    !ts.isFunctionExpression(set.right)
  )
    return;
  const owner = prototype(set.left.expression, ownerOf, aliases);
  return owner && { owner, key: set.left.name.text, fn: set.right };
}

/** The statements of a file or of a function's body. */
interface StatementList {
  readonly statements: readonly ts.Statement[];
  /** The list around the function. */
  readonly outer: StatementList | undefined;
}

/**
 * The statements of `source` and of every function in it, outer ones first. A bundler or a module wrapper puts a whole
 * program into a function, so what looks for the program's definitions looks in all of them.
 */
function statementLists(source: ts.SourceFile): readonly StatementList[] {
  const lists: StatementList[] = [];
  const visit = (node: ts.Node, outer: StatementList | undefined): void => {
    let list = outer;
    if (ts.isSourceFile(node) || (ts.isBlock(node) && ts.isFunctionLike(node.parent))) {
      list = { statements: node.statements, outer };
      lists.push(list);
    }
    ts.forEachChild(node, (child) => visit(child, list));
  };
  visit(source, undefined);
  return lists;
}
