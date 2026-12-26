// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";

/**
 * (#9655) The namespaces that another box gets, by `import * as name`, `export * as name` or `export { name }`. The analysis
 * does not follow a function that is called through one.
 */
export function sharedNamespaces(
  { statements }: TS.SourceFile,
  isForeign: (module: TS.Expression | undefined, node: TS.Node) => boolean,
): TS.Node[] {
  const own = new Set<string>();
  const shared: TS.Node[] = [];
  for (const node of statements.filter(ts.isImportDeclaration)) {
    const names = node.importClause?.namedBindings;
    if (!names || !ts.isNamespaceImport(names)) continue;
    if (isForeign(node.moduleSpecifier, node)) shared.push(node);
    own.add(names.name.text);
  }
  for (const node of statements.filter(ts.isExportDeclaration)) {
    const { exportClause: names, moduleSpecifier } = node;
    if (!names) continue;
    const isShared = ts.isNamespaceExport(names)
      ? true
      : !moduleSpecifier && names.elements.some(({ name, propertyName }) => own.has((propertyName ?? name).text));
    if (isShared) shared.push(node);
  }
  return shared;
}
