// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9323) An `import()` and its phase (§13.3.10): `import.defer()` and `import.source()` stop before the evaluation.
 * (#9336) `import.evaluate()` runs one module for `contracts/deferred-modules.ts`. */
import { isDeferredModulesFile } from "./contracts/deferred-modules.js";
import type { ImportPhase } from "./contracts/dynamic-import-helper.js";
import { ts } from "../ts-api.js";

export interface ImportCall extends ts.CallExpression {
  readonly expression: ts.ImportExpression | ts.MetaProperty;
}

/** The phase whose call `callee` starts: that of `import`, or by the name after it. */
function calleePhase(callee: ts.Node): ImportPhase | undefined {
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return "evaluation";
  if (!ts.isMetaProperty(callee) || callee.keywordToken !== ts.SyntaxKind.ImportKeyword) return undefined;
  const { text } = callee.name;
  if (text === "defer" || text === "source") return text;
  return text === "evaluate" && isDeferredModulesFile(callee.getSourceFile().fileName) ? text : undefined;
}

export const isImportExpression = (node: ts.Node): node is ImportCall =>
  ts.isCallExpression(node) && calleePhase(node.expression) !== undefined;

export const importPhase = ({ expression }: ImportCall): ImportPhase => calleePhase(expression)!;

/** A quick rejection for files with only static imports. Comments can
 * separate the keyword from the arguments. */
export const mayCallImport = (text: string) => /\bimport\s*[(\/]/.test(text);

/** Only ordinary evaluation requests. Visit nested arguments in the caller too. */
export function visitImportCalls(source: ts.SourceFile, onCall: (call: ImportCall) => void): void {
  if (!mayCallImport(source.text)) return;
  const visit = (node: ts.Node): void => {
    if (isImportExpression(node) && importPhase(node) === "evaluation") onCall(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
}
