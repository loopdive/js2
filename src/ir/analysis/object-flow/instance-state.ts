// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10670) One private write site and separate readers. The map can outlive the objects it describes.
// Keep at most one local store per key when the opposite is true (private-element-bodies.ts).
import { identifierIndex } from "../../../shared/callee-name-index.js";
import { classHeritage, isClassConstructor, isStaticElement } from "../../../shared/class-syntax.js";
import { ts } from "../../../ts-api.js";

/** Local state on the receiver, or a closure that receives the key as an argument. */
function stateUse(name: ts.Identifier, scope: ts.Block) {
  const access = name.parent;
  if (!ts.isPropertyAccessExpression(access) || access.expression !== name) return;
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access) return;
  const writes = access.name.text === "set";
  if ((!writes && access.name.text !== "get") || call.arguments.length !== (writes ? 2 : 1)) return;
  if (writes && !ts.isExpressionStatement(call.parent)) return;
  const member = ts.findAncestor(call, ts.isFunctionLike);
  const key = call.arguments[0]!;
  if (member && ts.isFunctionDeclaration(member) && member.parent === scope && ts.isIdentifier(key)) {
    if (member.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === key.text))
      return { owner: scope, member, writes };
    return;
  }
  if (
    !member ||
    key.kind !== ts.SyntaxKind.ThisKeyword ||
    !(isClassConstructor(member) || ts.isMethodDeclaration(member)) ||
    isStaticElement(member)
  )
    return;
  const owner = member.parent;
  if (!ts.isClassLike(owner) || classHeritage(owner)) return;
  if (writes && (!isClassConstructor(member) || call.parent.parent !== member.body)) return;
  return { owner, member, writes };
}

/** A storage hint only. Legalization still dispatches on the actual constructor. */
export function holdsPrivateState(expr: ts.NewExpression): boolean {
  if (expr.arguments?.length || !ts.isIdentifier(expr.expression) || expr.expression.text !== "WeakMap") return false;
  const decl = expr.parent;
  if (!decl || !ts.isVariableDeclaration(decl) || decl.initializer !== expr || !ts.isIdentifier(decl.name))
    return false;
  const statement = decl.parent.parent;
  if (!ts.isVariableStatement(statement)) return false;
  const scope = statement.parent;
  if (!ts.isBlock(scope) || !ts.isFunctionLike(scope.parent)) return false;
  let owner: ts.Node | undefined, writer: ts.Node | undefined;
  const readers = new Set<ts.Node>();
  for (const name of identifierIndex(expr.getSourceFile()).get(decl.name.text) ?? []) {
    if (name === decl.name || name.pos < scope.pos || name.end > scope.end) continue;
    const use = stateUse(name, scope);
    if (!use || (owner && owner !== use.owner)) return false;
    owner = use.owner;
    if (use.writes) {
      if (writer) return false;
      writer = use.member;
    } else readers.add(use.member);
  }
  return !!writer && readers.size > 0 && !readers.has(writer);
}
