// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) `constructor(private x: number)`: a field `x` of the class and a store into it. */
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
    if (isSuperCall(statement)) return statement;
    const tried = ts.isTryStatement(statement) && superStatement(statement.tryBlock.statements);
    if (tried) return tried;
  }
  return undefined;
}

const isSuperCall = (node: ts.Statement): boolean =>
  ts.isExpressionStatement(node) &&
  ts.isCallExpression(node.expression) &&
  node.expression.expression.kind === ts.SyntaxKind.SuperKeyword;

/** The names after which a class body reads on, so that a field needs its semicolon. */
const READS_ON: ReadonlySet<string> = new Set(["get", "set", "static", "async", "accessor"]);

/** Ends the field `node`, whose type goes, where its name alone would start another member. */
export function endField(node: ts.PropertyDeclaration, edits: TextEdits): void {
  const isBare = !node.initializer && ts.isIdentifier(node.name) && READS_ON.has(node.name.text);
  if (isBare && node.type && edits.text[node.end - 1] !== ";") edits.insert(node.end, ";");
}
