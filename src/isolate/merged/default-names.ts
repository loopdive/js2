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
    const [start, end] = [node.getStart(), node.end];
    if (ts.isExportAssignment(node) && !ts.isIdentifier(node.expression)) {
      const value = source.slice(node.expression.pos, end);
      return `${source.slice(0, start)}const ${NAME} =${value}; export default ${NAME};${source.slice(end)}`;
    }
    if (ts.isClassDeclaration(node) && !node.name) {
      const keyword = node.getChildren(tree).find(({ kind }) => kind === ts.SyntaxKind.ClassKeyword)!;
      return `${source.slice(0, keyword.end)} ${NAME}${source.slice(keyword.end)}`;
    }
  }
  return source;
}

const usesReserved = (node: TS.Node): boolean =>
  (ts.isIdentifier(node) && node.text.startsWith(RESERVED)) || ts.forEachChild(node, usesReserved) === true;
