// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `export default x` keeps the value `x` has at that statement (§16.2.3.7), but TypeScript makes it a second name for
 * `x`, which follows every later write. In parentheses it is an expression like any other, with a value of its own. A
 * global such as `Infinity` needs one too: no module declares what a second name would name. So does a property such as
 * `Math.max`, which is then no type any more; the export of an `import * as name`, often a class, stays a second name.
 */
import { identifierWritesOf, isBindingSiteName } from "../shared/binding-writes.js";
import { GLOBAL_VALUE_NAMES } from "../shared/contracts/provided-global-name.js";
import { importedNamespaces } from "../shared/module-requests.js";
import { forEachChild, ts } from "../ts-api.js";
import { HOLE, SourceEdits } from "./source-edits.js";

/** Whether `file` may write the `name` it exports after the statement, or `name` is a global. */
function isWrittenOrGlobal(file: ts.SourceFile, name: ts.Identifier): boolean {
  const mayWriteLater = (node: ts.Node): boolean =>
    identifierWritesOf(node).some(
      ({ target }) => target.text === name.text && !(ts.isVariableDeclaration(node) && node.end <= name.parent.pos),
    ) ||
    (forEachChild(node, (child) => mayWriteLater(child) || undefined) ?? false);
  const declares = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name.text && isBindingSiteName(node)) ||
    (forEachChild(node, (child) => declares(child) || undefined) ?? false);
  return (GLOBAL_VALUE_NAMES.has(name.text) && !declares(file)) || mayWriteLater(file);
}

/** Whether `expression` is an export of a module that `file` imports with `import * as name`. */
const isExportOfNamespace = (file: ts.SourceFile, { expression }: ts.PropertyAccessExpression): boolean =>
  ts.isIdentifier(expression) && importedNamespaces(file).some(({ text }) => text === expression.text);

/** Puts what an `export default` of `file` exports in parentheses, where a second name for it would not do. */
export function separateDefaultExport(file: ts.SourceFile): ts.SourceFile {
  const exported = file.statements.find(ts.isExportAssignment);
  if (!exported || exported.isExportEquals) return file;
  const { expression } = exported;
  const needsValue = ts.isIdentifier(expression)
    ? isWrittenOrGlobal(file, expression)
    : ts.isPropertyAccessExpression(expression) && !isExportOfNamespace(file, expression);
  if (!needsValue) return file;
  const edits = new SourceEdits();
  edits.add(expression, { kind: "expression", text: HOLE });
  edits.apply(file);
  return file;
}
