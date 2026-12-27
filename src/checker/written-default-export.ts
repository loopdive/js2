// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `export default x` keeps the value `x` has at that statement (§16.2.3.7), but TypeScript makes it a second name for
 * `x`, which follows every later write. In parentheses it is an expression like any other, with a value of its own. A
 * global such as `Infinity` needs one too: no module declares what a second name would name. So does a property such as
 * `Math.max`, unless it is the export of another module, which may be a type as well.
 */
import { identifierWritesOf, isBindingSiteName } from "../shared/binding-writes.js";
import { GLOBAL_VALUE_NAMES } from "../shared/contracts/provided-global-name.js";
import { forEachChild, ts } from "../ts-api.js";
import { HOLE, SourceEdits } from "./source-edits.js";

/** Whether `name` is what an `import * as name` of `file` declares. */
const isImportedNamespace = (file: ts.SourceFile, { text }: ts.Identifier): boolean =>
  file.statements.some((statement) => {
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
    return bindings !== undefined && ts.isNamespaceImport(bindings) && bindings.name.text === text;
  });

/** Whether the module `file` may write the name that `exported` exports after it did, or the name is a global. */
function isWrittenOrGlobal(file: ts.SourceFile, exported: ts.ExportAssignment, expression: ts.Identifier): boolean {
  const mayWriteLater = (node: ts.Node): boolean =>
    identifierWritesOf(node).some(
      ({ target }) => target.text === expression.text && !(ts.isVariableDeclaration(node) && node.end <= exported.pos),
    ) ||
    (forEachChild(node, (child) => mayWriteLater(child) || undefined) ?? false);
  const declares = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === expression.text && isBindingSiteName(node)) ||
    (forEachChild(node, (child) => declares(child) || undefined) ?? false);
  return (GLOBAL_VALUE_NAMES.has(expression.text) && !declares(file)) || mayWriteLater(file);
}

/** Puts what an `export default` of `file` exports in parentheses, where a second name for it would not do. */
export function separateWrittenDefaultExport(file: ts.SourceFile): ts.SourceFile {
  const exported = file.statements.find(ts.isExportAssignment);
  if (!exported || exported.isExportEquals) return file;
  const { expression } = exported;
  const needsValue = ts.isIdentifier(expression)
    ? isWrittenOrGlobal(file, exported, expression)
    : ts.isPropertyAccessExpression(expression) &&
      !(ts.isIdentifier(expression.expression) && isImportedNamespace(file, expression.expression));
  if (!needsValue) return file;
  const edits = new SourceEdits();
  edits.add(expression, { kind: "expression", text: HOLE });
  edits.apply(file);
  return file;
}
