// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9101) A sloppy `let` that is a whole statement before a line break: `if (x) let⏎{}`. The body of an `if`, a loop, a
 * `with` or a label is a Statement and never a LexicalDeclaration, so a `let` there before a `{` or a name on the next
 * line is an identifier, and automatic semicolon insertion ends its statement (§12.10.1, §14.5). TypeScript parses a
 * declaration that goes on after the line break. A `let [` stays the SyntaxError the lookahead of §14.5 makes it.
 */
import { isStrictContext } from "../shared/is-strict-function.js";
import { ts } from "../ts-api.js";

const LET = "let";

/**
 * `source`, a Script, with a `;` in place of the white space after each such `let`: every offset stays. One inside a
 * function stays as it is, since the function's text would show the `;`.
 */
export function endLetStatements(source: string): string {
  if (!/\blet[^\S\r\n]*(?:[\r\n\u2028\u2029]|\/[/*])/.test(source)) return source;
  const file = ts.createSourceFile("let-statements.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const ends: number[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isVariableStatement(node) && isStatementBody(node) && endsAfterLet(node, source)) ends.push(node.getStart());
    ts.forEachChild(node, visit);
  };
  if (!isStrictContext(file, false)) visit(file);
  return ends.reduce((text, start) => {
    const end = start + LET.length;
    return `${text.slice(0, end)};${text.slice(end + 1)}`;
  }, source);
}

function endsAfterLet({ declarationList }: ts.VariableStatement, source: string): boolean {
  const start = declarationList.getStart();
  const [first] = declarationList.declarations;
  if (!source.startsWith(LET, start) || first === undefined || ts.isArrayBindingPattern(first.name)) return false;
  const gap = source.slice(start + LET.length, first.name.getStart());
  return /^\s/.test(gap) && /[\r\n\u2028\u2029]/.test(gap);
}

/** Whether `statement` stands where the grammar has a Statement and no declaration. */
const isStatementBody = ({ parent }: ts.VariableStatement): boolean =>
  ts.isIfStatement(parent) ||
  ts.isIterationStatement(parent, false) ||
  ts.isWithStatement(parent) ||
  ts.isLabeledStatement(parent);
