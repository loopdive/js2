// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { tryOut } from "../ir/eval/trial/trial-run.js";
import { Obj, truth } from "../ir/eval/trial/values.js";
import { constantStringValue } from "../shared/literal-string-value.js";
import { WORKER_THREADS_GLOBAL } from "../shared/contracts/thread-host.js";
import { ts } from "../ts-api.js";

export type LinkWorker = (name: string) => boolean;

/** Resolve filename workers separately from eval text, even when both use the same string. */
export function workerTexts(source: ts.SourceFile, link?: LinkWorker) {
  const texts = new Set<string>();
  const unknown = new Set<ts.Node>();
  tryOut(source, (site, { path }, [text, options]) => {
    if (path !== `${WORKER_THREADS_GLOBAL}.Worker`) return;
    const isText = options instanceof Obj && truth(options.members.get("eval")) === true;
    if (isText && typeof text === "string") texts.add(text);
    else if (typeof text !== "string" || !link?.(text)) unknown.add(site);
  });
  // The run may end before it comes to all of them.
  const isWorker = workerNames(source);
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isNewExpression(node) || !node.arguments?.[0] || !isWorker(node.expression)) return;
    const text = constantStringValue(node.arguments[0]!);
    if (text === undefined) return;
    const options = node.arguments[1];
    if (options && isForText(options)) texts.add(text);
    else if (!options || ts.isObjectLiteralExpression(options)) link?.(text);
  };
  visit(source);
  const places = [...unknown].map((site) => {
    const { line, character } = source.getLineAndCharacterOfPosition(site.getStart());
    return { file: source.fileName, line: line + 1, column: character + 1 };
  });
  return { texts: [...texts], unknown: places };
}

/** Whether an expression is the class `Worker` of the library, as far as its name tells. */
function workerNames(source: ts.SourceFile): (callee: ts.Expression) => boolean {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isBindingElement(node) || !ts.isIdentifier(node.name)) return;
    const { initializer } = node.parent.parent as ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement;
    const member = node.propertyName ?? node.name;
    if (initializer?.getText() === WORKER_THREADS_GLOBAL && ts.isIdentifier(member) && member.text === "Worker")
      names.add(node.name.text);
  };
  visit(source);
  return (callee) =>
    ts.isPropertyAccessExpression(callee) ? callee.name.text === "Worker" : names.has(callee.getText());
}

/** `{ eval: true }`, among other options. */
const isForText = (options: ts.Expression): boolean =>
  ts.isObjectLiteralExpression(options) &&
  options.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      property.name.text === "eval" &&
      property.initializer.kind === ts.SyntaxKind.TrueKeyword,
  );
