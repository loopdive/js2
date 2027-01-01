// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Recognize imports of createRequire without replacing any other member of node:module. */
import { creatorNames } from "./cjs-created-require.js";
import { replacement, type TextEdit } from "./cjs-module-loader.js";
import { bindsBelow } from "../../ir/analysis/ast-scope.js";
import { isNonReferenceName } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { exportedBindings } from "./cjs-loader-bindings.js";
import { importSpecifier } from "../../resolve/module-specifiers.js";
import { importedId } from "./cjs-request-values.js";

export function creatorBinding(source: ts.SourceFile, factory: string, edits: TextEdit[], commonJs: boolean) {
  if (commonJs) return { creator: creators(source, factory, edits), exports: new Set<string>() };
  return importedCreators(source, factory, edits);
}

function matchesCreator(
  source: ts.SourceFile,
  functions: ReadonlySet<string>,
  modules: Pick<Set<string>, "has">,
  members: ReadonlySet<string>,
) {
  return (node: ts.Expression) =>
    ts.isIdentifier(node)
      ? functions.has(node.text) && !bindsBelow(node, source)
      : ts.isPropertyAccessExpression(node) &&
        members.has(node.name.text) &&
        ts.isIdentifier(node.expression) &&
        modules.has(node.expression.text) &&
        !bindsBelow(node.expression, source);
}

function moduleCall(node: ts.Expression) {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0]!)) return;
  const id = importedId(node);
  return id === "node:module" || id === "module" ? id : undefined;
}

/** Keep the original module whenever another member or the module itself escapes. */
function onlyCreator(source: ts.SourceFile, name: string) {
  function other(node: ts.Node): boolean {
    if (ts.isImportDeclaration(node)) return false;
    if (ts.isIdentifier(node) && node.text === name && !isNonReferenceName(node) && !bindsBelow(node, source)) {
      const parent = node.parent;
      return (
        !ts.isPropertyAccessExpression(parent) ||
        parent.expression !== node ||
        parent.name.text !== "createRequire" ||
        !ts.isCallExpression(parent.parent) ||
        parent.parent.expression !== parent
      );
    }
    return ts.forEachChild(node, other) ?? false;
  }
  return !other(source);
}

function importedCreators(source: ts.SourceFile, factory: string, edits: TextEdit[]) {
  const { functions, modules } = creatorNames(source);
  if ([...modules.keys()].some((name) => !onlyCreator(source, name))) return;
  const exports = new Set(
    exportedBindings(source, false, (node) =>
      ts.isIdentifier(node) && functions.has(node.text) ? true : undefined,
    ).keys(),
  );
  // Keep the remaining named imports and exports bound to the real builtin.
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    if (!/^(node:)?module$/.test(importSpecifier(statement) ?? "")) continue;
    const importing = ts.isImportDeclaration(statement);
    if (importing ? statement.importClause?.isTypeOnly : statement.isTypeOnly) continue;
    const clause = importing ? statement.importClause?.namedBindings : statement.exportClause;
    const linked = [...modules]
      .filter(([, owner]) => owner === statement)
      .map(([name]) => `const ${name} = { createRequire: ${factory} };`);
    const keep: string[] = [];
    if (clause && (ts.isNamedImports(clause) || ts.isNamedExports(clause))) {
      for (const item of clause.elements) {
        if (item.isTypeOnly || (item.propertyName ?? item.name).text !== "createRequire") keep.push(item.getText());
        else if (importing) linked.push(`const ${item.name.text} = ${factory};`);
        else {
          linked.push(`export { ${factory} as ${item.name.getText()} };`);
          exports.add(item.name.text);
        }
      }
    }
    if (!linked.length) continue;
    if (keep.length)
      linked.push(
        `${importing ? "import" : "export"} { ${keep.join(",")} } from ${statement.moduleSpecifier!.getText()};`,
      );
    edits.push(replacement(statement, linked.join("\n")));
  }
  if (!edits.length) return;
  return { creator: matchesCreator(source, functions, modules, new Set(["createRequire"])), exports };
}

/** Replace only the builtin binding. Ordinary calls, their arguments and shadowed names stay intact. */
function creators(source: ts.SourceFile, factory: string, edits: TextEdit[]) {
  const aliases = new Set<string>();
  const modules = new Set<string>();
  const builtin = (id: string) => {
    const value = `{createRequire: ${factory}}`;
    return id === "module"
      ? `(require.cache.module === undefined ? ${value} : require.cache.module.exports)`
      : `(${value})`;
  };
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (initializer && ts.isIdentifier(name)) {
        const id = moduleCall(initializer);
        if (id && onlyCreator(source, name.text)) {
          modules.add(name.text);
          edits.push(replacement(initializer, builtin(id)));
          continue;
        }
      }
      if (
        initializer &&
        ts.isIdentifier(name) &&
        ts.isPropertyAccessExpression(initializer) &&
        initializer.name.text === "createRequire"
      ) {
        const id = moduleCall(initializer.expression);
        if (id) {
          aliases.add(name.text);
          edits.push(replacement(initializer.expression, builtin(id)));
        }
        continue;
      }
      if (!initializer || !ts.isObjectBindingPattern(name) || name.elements.length !== 1) continue;
      const item = name.elements[0]!;
      if (
        !ts.isIdentifier(item.name) ||
        item.dotDotDotToken ||
        item.initializer ||
        (item.propertyName ?? item.name).getText() !== "createRequire"
      )
        continue;
      const id = moduleCall(initializer);
      if (!id) continue;
      aliases.add(item.name.text);
      edits.push(replacement(initializer, builtin(id)));
    }
  }
  return (node: ts.Expression) => {
    if (ts.isIdentifier(node)) return aliases.has(node.text) && !bindsBelow(node, source);
    if (!ts.isPropertyAccessExpression(node) || node.name.text !== "createRequire") return false;
    if (ts.isIdentifier(node.expression) && modules.has(node.expression.text) && !bindsBelow(node.expression, source))
      return true;
    const id = moduleCall(node.expression);
    if (!id) return false;
    edits.push(replacement(node.expression, builtin(id)));
    return true;
  };
}
