// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9655) Gives a default export without a name one, because the analysis follows an import by the name it means. */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";
import { RESERVED } from "./copy.js";

const NAME = `${RESERVED}default`;

export function withDefaultName(file: string, source: string): string {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (usesReserved(tree)) throw new Error(`${file} uses a name that starts with ${RESERVED}`);
  for (const node of tree.statements) {
    const start = valueWithoutName(node);
    if (start === undefined) continue;
    const value = source.slice(start, node.end);
    return `${source.slice(0, node.getStart())}const ${NAME} =${value}; export default ${NAME};${source.slice(node.end)}`;
  }
  return source;
}

/** Where the value behind `export default` starts. */
function valueWithoutName(node: TS.Statement): number | undefined {
  if (ts.isExportAssignment(node)) return ts.isIdentifier(node.expression) ? undefined : node.expression.pos;
  return ts.isClassDeclaration(node) && !node.name ? node.modifiers?.end : undefined;
}

const usesReserved = (node: TS.Node): boolean =>
  (ts.isIdentifier(node) && node.text.startsWith(RESERVED)) || ts.forEachChild(node, usesReserved) === true;
