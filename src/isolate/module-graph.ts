// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What each file imports and exports, as far as isolating the files from each other needs it. */

import { ts } from "../ts-api.js";

export interface ImportedName {
  /** The file it comes from. */
  file: string;
  /** Its name there, `default` for a default export. */
  name: string;
}

/** A function with the most arguments it looks at, or a value, which is copied once. */
export type ExportKind = { parameters: number } | "value";

export interface IsolatedFile {
  file: string;
  /** With the full relative path in place of each import's specifier. */
  source: string;
  imports: ImportedName[];
  /** By exported name. */
  exports: Map<string, ExportKind>;
}

/** The files that `entry` needs, each behind those it imports. */
export function moduleGraph(files: Readonly<Record<string, string>>, entry: string): IsolatedFile[] {
  const ordered = new Map<string, IsolatedFile>();
  const open = new Set<string>();
  const visit = (file: string) => {
    if (ordered.has(file)) return;
    // A cycle would let a module be entered again while it waits for a call.
    if (open.has(file)) throw new Error(`Cannot isolate files that import each other: ${[...open, file].join(" -> ")}`);
    open.add(file);
    const parsed = parseFile(files, file);
    for (const imported of parsed.imports) visit(imported.file);
    open.delete(file);
    ordered.set(file, parsed);
  };
  visit(entry);
  return [...ordered.values()];
}

function parseFile(files: Readonly<Record<string, string>>, file: string): IsolatedFile {
  const tree = ts.createSourceFile(file, files[file]!, ts.ScriptTarget.Latest, true);
  const refuse = (node: import("typescript").Node, what: string): never => {
    const { line } = tree.getLineAndCharacterOfPosition(node.getStart());
    throw new Error(`Cannot isolate ${file}:${line + 1}: ${what}`);
  };
  const imports: ImportedName[] = [];
  let source = "";
  let copied = 0;
  const exports: IsolatedFile["exports"] = new Map();
  const functions = new Map<string, ExportKind>();

  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node)) {
      const specifier = node.moduleSpecifier as import("typescript").StringLiteral;
      const from = resolveImport(files, file, specifier.text);
      source += tree.text.slice(copied, specifier.getStart()) + JSON.stringify(relativePath(file, from));
      copied = specifier.end;
      const clause = node.importClause;
      if (clause?.name) imports.push({ file: from, name: "default" });
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) refuse(node, "import * as a namespace");
      if (bindings && ts.isNamedImports(bindings)) {
        for (const { name, propertyName } of bindings.elements) {
          imports.push({ file: from, name: (propertyName ?? name).text });
        }
      }
      if (!clause) refuse(node, "import without names");
    } else if (ts.isFunctionDeclaration(node)) {
      if (node.name) functions.set(node.name.text, functionKind(node));
      const kind = ts.getCombinedModifierFlags(node);
      if (kind & ts.ModifierFlags.Export) {
        if (node.asteriskToken || kind & ts.ModifierFlags.Async) refuse(node, "exported async or generator function");
        exports.set(kind & ts.ModifierFlags.Default ? "default" : node.name!.text, functionKind(node));
      }
    } else if (ts.isVariableStatement(node)) {
      const exported = node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
      for (const { name, initializer } of node.declarationList.declarations) {
        if (!ts.isIdentifier(name)) {
          if (exported) refuse(node, "exported destructuring");
          continue;
        }
        const kind = initializer ? expressionKind(initializer, functions) : "value";
        if (kind !== "value") functions.set(name.text, kind);
        if (exported) exports.set(name.text, kind);
      }
    } else if (ts.isExportAssignment(node)) {
      exports.set("default", expressionKind(node.expression, functions));
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier || !node.exportClause || !ts.isNamedExports(node.exportClause)) {
        return refuse(node, "export from another file");
      }
      for (const { name, propertyName } of node.exportClause.elements) {
        exports.set(name.text, functions.get((propertyName ?? name).text) ?? "value");
      }
    } else if (ts.isClassDeclaration(node) && ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) {
      refuse(node, "exported class");
    }
  }
  return { file, source: source + tree.text.slice(copied), imports: unique(imports), exports };
}

/** The most arguments that a call of a function without a fixed number of parameters can pass. */
const MOST_ARGUMENTS = 8;

function functionKind(node: import("typescript").SignatureDeclaration): ExportKind {
  const isVariadic =
    node.parameters.some((parameter) => parameter.dotDotDotToken) || /\barguments\b/.test(node.getText());
  return { parameters: isVariadic ? MOST_ARGUMENTS : node.parameters.length };
}

function expressionKind(node: import("typescript").Expression, functions: ReadonlyMap<string, ExportKind>): ExportKind {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return functionKind(node);
  return (ts.isIdentifier(node) && functions.get(node.text)) || "value";
}

/** `to` as the file `from` names it in an import. */
export const relativePath = (from: string, to: string): string =>
  `${"../".repeat(from.split("/").length - 1) || "./"}${to}`;

const unique = (imports: ImportedName[]): ImportedName[] => [
  ...new Map(imports.map((entry) => [`${entry.file} ${entry.name}`, entry])).values(),
];

function resolveImport(files: Readonly<Record<string, string>>, from: string, specifier: string): string {
  const path = specifier.startsWith(".")
    ? new URL(specifier, `file:///${from}`).pathname.slice(1)
    : `node_modules/${specifier}`;
  const found = [path, `${path}.js`, `${path}/index.js`].find((candidate) => candidate in files);
  if (!found) throw new Error(`${from} imports ${specifier}, which is not among the files`);
  return found;
}
