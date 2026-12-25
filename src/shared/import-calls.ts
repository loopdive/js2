// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9323) An `import()` and its phase (§13.3.10): `import.defer()` and `import.source()` stop before the evaluation. */
import type { ImportPhase } from "./contracts/dynamic-import-helper.js";
import { ts } from "../ts-api.js";

export interface ImportCall extends ts.CallExpression {
  readonly expression: ts.ImportExpression | ts.MetaProperty;
}

/** The phase whose call `callee` starts: that of `import`, `import.defer` or `import.source`. */
function calleePhase(callee: ts.Node): ImportPhase | undefined {
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return "evaluation";
  if (!ts.isMetaProperty(callee) || callee.keywordToken !== ts.SyntaxKind.ImportKeyword) return undefined;
  const { text } = callee.name;
  return text === "defer" || text === "source" ? text : undefined;
}

export const isImportExpression = (node: ts.Node): node is ImportCall =>
  ts.isCallExpression(node) && calleePhase(node.expression) !== undefined;

export const importPhase = ({ expression }: ImportCall): ImportPhase => calleePhase(expression)!;
