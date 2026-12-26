// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9222) The stores of a sloppy eval text into a strict script's variables, made by functions of the script. */
import { isAssignmentOperator, storesRightOperand } from "../../shared/binding-writes.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { applyEdits, insertion, markedText, textMark, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowScript } from "../analysis/ast-scope.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { declaredAtScriptStart } from "./eval-rewrite.js";
import { placeOfMark } from "./place-of-mark.js";
import { WRITTEN_VALUE } from "./written-names.js";

/** What makes the text the body of a function, where a `return` and the names of a function's scope mean the same. */
const HEAD = "(function () {";
const TAIL = "\n})";

/**
 * `body` with each plain or compound store into a `var` of the script as a call of a function that the script's start
 * gets: the program knows every store of its own code into those. A function of the text answers the text it had
 * (`textMark`); one that has no place for it keeps its stores, and so does a class, whose code is strict.
 */
export function storedByScript(script: ts.SourceFile, atScript: string[], body: string): string {
  const declared = new Set(scriptGlobalDeclarations(script).names);
  const file = ts.createSourceFile("body.js", HEAD + body + TAIL, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: TextEdit[] = [];
  const visit = (node: ts.Node): void => {
    if (isScriptStore(node, declared)) edits.push(...storeEdits(node, atScript));
    ts.forEachChild(node, (child) => {
      if (ts.isFunctionLike(child)) visitFunction(child);
      else if (!ts.isClassLike(child)) visit(child);
    });
  };
  const visitFunction = (fn: ts.SignatureDeclaration): void => {
    const place = placeOfMark(fn);
    if (place === undefined) return;
    const before = edits.length;
    ts.forEachChild(fn, visit);
    if (edits.length > before && markedText(fn.getText()) === undefined)
      edits.push(insertion(place, ` ${textMark(fn.getText())}`));
  };
  const statement = file.statements[0] as ts.ExpressionStatement;
  visit(((statement.expression as ts.ParenthesizedExpression).expression as ts.FunctionExpression).body);
  return applyEdits(file.text, edits).slice(HEAD.length, -TAIL.length);
}

type ScriptStore = ts.BinaryExpression & { readonly left: ts.Identifier };

/** `x = v` or `x += v` for a name the script declares, not a pattern's default. An unnamed function gets its name there. */
function isScriptStore(node: ts.Node, declared: ReadonlySet<string>): node is ScriptStore {
  if (!ts.isBinaryExpression(node) || !ts.isIdentifier(node.left) || !declared.has(node.left.text)) return false;
  const operator = node.operatorToken.kind;
  return (
    isAssignmentOperator(operator) &&
    (operator === ts.SyntaxKind.EqualsToken || !storesRightOperand(operator)) &&
    !isAssignedByPatternOrForOfHead(node.left) &&
    !resolvesBelowScript(node.left) &&
    !isInWithBody(node) &&
    !isAnonymousFunctionDefinition(node.right)
  );
}

function storeEdits({ left, operatorToken, right }: ScriptStore, atScript: string[]): readonly TextEdit[] {
  const name = left.text;
  const store = declaredAtScriptStart(
    atScript,
    `store_${name}`,
    `(${WRITTEN_VALUE}) => { try { ${name} = ${WRITTEN_VALUE}; } catch {} return ${WRITTEN_VALUE}; }`,
  );
  const operator = operatorToken.getText().slice(0, -1);
  const [open, close] = operator ? [`${store}(${name} ${operator} (`, "))"] : [`${store}(`, ")"];
  return [{ pos: left.getStart(), end: right.getStart(), text: open }, insertion(right.end, close)];
}
