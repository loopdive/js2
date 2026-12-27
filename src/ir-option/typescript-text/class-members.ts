// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) `constructor(private x: number)`: a field `x` of the class and a store into it. */
import { isSuperCall } from "../../ir/objects/super-syntax.js";
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { ts } from "../../ts-api.js";
import type { TextEdits } from "./text-edits.js";

/** Writes out the fields that the parameters of the constructor of `node` declare. */
export function parameterFields(node: ts.ClassLikeDeclaration, edits: TextEdits): void {
  const written = node.members.find(
    (member): member is ts.ConstructorDeclaration => ts.isConstructorDeclaration(member) && member.body !== undefined,
  );
  const names = (written?.parameters ?? [])
    .filter((parameter) => ts.isParameterPropertyDeclaration(parameter, parameter.parent))
    .flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text] : []));
  if (!written?.body || names.length === 0) return;
  edits.insert(node.members.pos, names.map((name) => ` ${name};`).join(""));
  const place = startOfStores(written.body);
  // The statement in front may have no semicolon.
  edits.insert(place, `; ${names.map((name) => `this.${name} = ${name};`).join(" ")}`);
}

/** Behind the call of the parent's constructor, or behind the directives. */
function startOfStores({ statements }: ts.Block): number {
  const superCall = superStatement(statements);
  if (superCall) return superCall.end;
  let place = statements.pos;
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    place = statement.end;
  }
  return place;
}

function superStatement(statements: readonly ts.Statement[]): ts.Statement | undefined {
  for (const statement of statements) {
    if (ts.isExpressionStatement(statement) && isSuperCall(skipTransparentExpressions(statement.expression)))
      return statement;
    const tried = ts.isTryStatement(statement) && superStatement(statement.tryBlock.statements);
    if (tried) return tried;
  }
  return undefined;
}
