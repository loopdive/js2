// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What one source file names of other modules and exports itself, read from its syntax tree. Shared by the graph
// walks of `src/resolve.ts`, `consumer-driven-barrels.ts` and `cjs-loader-graph.ts`.

import { extractRequireSpecifier } from "../cjs-rewrite.js";
import { boundIdentifiers } from "../shared/var-declaration-lists.js";
import { importPhase, isImportExpression } from "../shared/import-calls.js";
import { ts } from "../ts-api.js";

function scriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (/\.[cm]?js$/.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Parse one file of a module graph, with parent links. */
export function parseModule(filePath: string, content: string): ts.SourceFile {
  return ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind(filePath));
}

export function bindingNames(name: ts.BindingName, out: Set<string>): void {
  for (const { text } of boundIdentifiers(name)) out.add(text);
}

export function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return (
    (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)?.some((modifier) => modifier.kind === kind) ?? false
  );
}

/** The names a statement exports itself; `export *` adds none here. */
export function directExportNames(statement: ts.Statement): Set<string> {
  const names = new Set<string>();
  if (ts.isExportAssignment(statement)) {
    if (!statement.isExportEquals) names.add("default");
    return names;
  }
  if (ts.isExportDeclaration(statement)) {
    if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) names.add(element.name.text);
    } else if (statement.exportClause && ts.isNamespaceExport(statement.exportClause)) {
      names.add(statement.exportClause.name.text);
    }
    return names;
  }
  if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) return names;
  if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
    names.add("default");
    return names;
  }
  if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)) &&
    statement.name
  ) {
    if (ts.isIdentifier(statement.name) || ts.isStringLiteral(statement.name)) names.add(statement.name.text);
    return names;
  }
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) bindingNames(declaration.name, names);
  }
  return names;
}

/** The specifier of `import … from "x"`, `import "x"` and `export … from "x"`. */
export function importSpecifier(statement: ts.Statement): string | undefined {
  if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return undefined;
  const specifier = statement.moduleSpecifier;
  return specifier && ts.isStringLiteral(specifier) ? specifier.text : undefined;
}

/** The literal names of the modules that the file's `import()` calls evaluate. */
export function importCallSpecifiers(source: ts.SourceFile): Set<string> {
  const specifiers = new Set<string>();
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!isImportExpression(node) || importPhase(node) !== "evaluation") return;
    const specifier = node.arguments[0];
    if (specifier && ts.isStringLiteralLike(specifier)) specifiers.add(specifier.text);
  };
  if (/\bimport\b[^"'`;]*\(/.test(source.text)) visit(source);
  return specifiers;
}

/** The names whose values a statement takes from a module, or hands on; a namespace and `export *` name none. */
export function importedNames(statement: ts.Statement): string[] {
  const clause = ts.isImportDeclaration(statement)
    ? statement.importClause?.namedBindings
    : ts.isExportDeclaration(statement)
      ? statement.exportClause
      : undefined;
  if (!clause || !(ts.isNamedImports(clause) || ts.isNamedExports(clause))) return [];
  if (ts.isTypeOnlyImportOrExportDeclaration(clause.parent)) return [];
  return clause.elements.flatMap((each) => (each.isTypeOnly ? [] : (each.propertyName ?? each.name).text));
}

/**
 * The static requires of a variable statement. Some CommonJS bindings wrap one, e.g. `const debug =
 * require("debug")("namespace")`: no import declaration is equivalent, but the package edge is static.
 */
export function staticRequireSpecifiers(statement: ts.Statement): Set<string> {
  const specifiers = new Set<string>();
  if (!ts.isVariableStatement(statement)) return specifiers;
  const scan = (node: ts.Node): void => {
    const specifier = extractRequireSpecifier(node);
    if (specifier === null) ts.forEachChild(node, scan);
    else specifiers.add(specifier);
  };
  for (const declaration of statement.declarationList.declarations) {
    if (declaration.initializer) scan(declaration.initializer);
  }
  return specifiers;
}

/**
 * TypeScript's JSDoc imports are checker-visible module edges but not `ImportDeclaration`s. ESLint uses both
 * `import("...")` typedefs and the `@import { T } from "..."` form for declaration-only packages.
 */
export function jsdocImportSpecifiers(content: string): Set<string> {
  const specifiers = new Set<string>();
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, content);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const comment = scanner.getTokenText();
    for (const match of comment.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) specifiers.add(match[1]);
    for (const match of comment.matchAll(/@import[^\r\n]*?\bfrom\s+["']([^"']+)["']/g)) specifiers.add(match[1]);
  }
  return specifiers;
}

/** The installed package that the file belongs to; undefined for a file of the program itself. */
export const packageOfFile = (fileName: string): string | undefined =>
  /^(?:.*[\\/])?node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(fileName)?.[1];
