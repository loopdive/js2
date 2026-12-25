// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `export default x` keeps the value `x` has at that statement (§16.2.3.7), but TypeScript makes it a second name for
 * `x`, which follows every later write. In parentheses it is an expression like any other, with a value of its own.
 */
import { identifierWritesOf } from "../shared/binding-writes.js";
import { forEachChild, ts } from "../ts-api.js";
import { HOLE, SourceEdits } from "./source-edits.js";

/** Puts the name an `export default` of `file` exports in parentheses, if the module may write it later. */
export function separateWrittenDefaultExport(file: ts.SourceFile): ts.SourceFile {
  const exported = file.statements.find(ts.isExportAssignment);
  if (!exported || exported.isExportEquals || !ts.isIdentifier(exported.expression)) return file;
  const { expression } = exported;
  const mayWriteLater = (node: ts.Node): boolean =>
    identifierWritesOf(node).some(
      ({ target }) => target.text === expression.text && !(ts.isVariableDeclaration(node) && node.end <= exported.pos),
    ) ||
    (forEachChild(node, (child) => mayWriteLater(child) || undefined) ?? false);
  if (!mayWriteLater(file)) return file;
  const edits = new SourceEdits();
  edits.add(expression, { kind: "expression", text: HOLE });
  edits.apply(file);
  return file;
}
