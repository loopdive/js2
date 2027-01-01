// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { replacement, type TextEdit } from "../commonjs/cjs-module-loader.js";
import { importPhase, isImportExpression } from "../../shared/import-calls.js";
import { posix } from "node:path";
import { requestValues, type RequestContext } from "../commonjs/cjs-request-values.js";
import { ts } from "../../ts-api.js";

// Embedded requests can be inferred from local expressions even when
// the copy's eventual filename and containing project are unknown.
const local: RequestContext = {
  paths: posix,
  filename: () => undefined,
  resolve: () => undefined,
  source: () => undefined,
};

// Rewrite just the callee. Nested calls, attributes and computed arguments
// keep their original evaluation order and can receive independent edits.
export function guestImportEdits(
  source: ts.SourceFile,
  importer: string,
  linked: (id: string) => boolean,
  data: Set<string>,
) {
  const edits: TextEdit[] = [];
  function visit(node: ts.Node): void {
    if (isImportExpression(node) && importPhase(node) === "evaluation") {
      const id = node.arguments[0];
      if (id) {
        const literal = ts.isStringLiteralLike(id) ? id.text : undefined;
        const candidates = literal !== undefined ? [literal] : requestValues(id, local);
        for (const candidate of candidates ?? []) if (/^data:/i.test(candidate)) data.add(candidate);
        if (literal === undefined || data.has(literal) || !linked(literal))
          edits.push(replacement(node.expression, importer));
      }
    }
    ts.forEachChild(node, visit);
  }
  if (source.text.includes("import")) visit(source);
  return edits;
}
