// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What one file imports and exports, as far as isolating it needs it. */

import type * as TS from "typescript";
import { ts } from "../ts-api.js";
import { APP, packageOf } from "./packages.js";

export interface ImportedName {
  /** The file it comes from. */
  file: string;
  /** Its name there, `default` for a default export. */
  name: string;
}

export interface FunctionKind {
  /** The most arguments the function looks at. */
  parameters: number;
  /** It can look at more, but a call from another box cannot pass more. */
  isVariadic?: boolean;
}

/** A name that passes on what another file exports has that file and name. */
export type ParsedExport = FunctionKind | "value" | ImportedName | { refused: string };

export interface ParsedFile {
  /** With the full relative path in place of each import's specifier. */
  source: string;
  /** The name is `*` for a namespace and empty for an import that only runs the file. */
  imports: { from: ImportedName; line: number }[];
  exports: Map<string, ParsedExport>;
}

export function parseFile(
  files: Readonly<Record<string, string>>,
  file: string,
  /** The file to import in place of the one that a specifier means. */
  standIn: (from: string) => string = (from) => from,
): ParsedFile {
  const tree = ts.createSourceFile(file, files[file]!, ts.ScriptTarget.Latest, true);
  const imports: ParsedFile["imports"] = [];
  const exports: ParsedFile["exports"] = new Map();
  /** What the names of the file stand for, unless it is a value. */
  const names = new Map<string, ParsedExport>();
  let source = "";
  let copied = 0;

  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier as TS.StringLiteral;
      const from = resolveImport(files, file, specifier.text);
      source += tree.text.slice(copied, specifier.getStart()) + JSON.stringify(relativePath(file, standIn(from)));
      copied = specifier.end;
      const line = tree.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const { name, as } of ts.isImportDeclaration(node) ? importedNames(node) : passedOn(node)) {
        imports.push({ from: { file: from, name }, line });
        if (as) (ts.isImportDeclaration(node) ? names : exports).set(as, { file: from, name });
      }
    } else {
      readDeclaration(node, names, exports);
    }
  }
  // An export list may stand above what it names.
  for (const node of tree.statements) {
    if (!ts.isExportDeclaration(node) || node.moduleSpecifier || !node.exportClause) continue;
    for (const { name, propertyName } of (node.exportClause as TS.NamedExports).elements) {
      exports.set(name.text, names.get((propertyName ?? name).text) ?? "value");
    }
  }
  return { source: source + tree.text.slice(copied), imports, exports };
}

interface Binding {
  name: string;
  as?: string;
}

function importedNames({ importClause }: TS.ImportDeclaration): Binding[] {
  if (!importClause) return [{ name: "" }];
  const { name, namedBindings } = importClause;
  const list: Binding[] = name ? [{ name: "default", as: name.text }] : [];
  if (!namedBindings) return list;
  if (ts.isNamespaceImport(namedBindings)) return [...list, { name: "*", as: namedBindings.name.text }];
  return [...list, ...namedBindings.elements.map(renamed)];
}

function passedOn({ exportClause }: TS.ExportDeclaration): Binding[] {
  if (!exportClause) return [{ name: "*" }];
  return ts.isNamespaceExport(exportClause)
    ? [{ name: "*", as: exportClause.name.text }]
    : exportClause.elements.map(renamed);
}

const renamed = ({ name, propertyName }: TS.ImportSpecifier | TS.ExportSpecifier): Binding => ({
  name: (propertyName ?? name).text,
  as: name.text,
});

function readDeclaration(
  node: TS.Statement,
  names: Map<string, ParsedExport>,
  exports: Map<string, ParsedExport>,
): void {
  if (ts.isExportAssignment(node)) {
    exports.set("default", expressionKind(node.expression, names));
  } else if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    const kind = ts.isClassDeclaration(node) ? { refused: "exported class" } : functionKind(node);
    if (node.name) names.set(node.name.text, kind);
    const flags = ts.getCombinedModifierFlags(node);
    if (flags & ts.ModifierFlags.Export) {
      exports.set(flags & ts.ModifierFlags.Default ? "default" : node.name!.text, kind);
    }
  } else if (ts.isVariableStatement(node)) {
    const isExported = node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
    for (const { name, initializer } of node.declarationList.declarations) {
      for (const [text, kind] of declaredNames(name, initializer ? expressionKind(initializer, names) : "value")) {
        names.set(text, kind);
        if (isExported) exports.set(text, kind);
      }
    }
  }
}

/** Destructuring gives values: whether one of them is a function shows only when the program runs. */
function declaredNames(name: TS.BindingName, kind: ParsedExport): [string, ParsedExport][] {
  if (ts.isIdentifier(name)) return [[name.text, kind]];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : declaredNames(element.name, "value"),
  );
}

/** The most arguments that a call of a function without a fixed number of parameters can pass. */
export const MOST_ARGUMENTS = 8;

function functionKind(node: TS.SignatureDeclaration): ParsedExport {
  const { asteriskToken } = node as TS.FunctionDeclaration;
  if (asteriskToken || ts.getCombinedModifierFlags(node as TS.Declaration) & ts.ModifierFlags.Async) {
    return { refused: "exported async or generator function" };
  }
  const isVariadic =
    node.parameters.some((parameter) => parameter.dotDotDotToken) || /\barguments\b/.test(node.getText());
  return isVariadic ? { parameters: MOST_ARGUMENTS, isVariadic } : { parameters: node.parameters.length };
}

function expressionKind(node: TS.Expression, names: ReadonlyMap<string, ParsedExport>): ParsedExport {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return functionKind(node);
  return (ts.isIdentifier(node) && names.get(node.text)) || "value";
}

/** `to` as the file `from` names it in an import. */
export const relativePath = (from: string, to: string): string =>
  `${"../".repeat(from.split("/").length - 1) || "./"}${to}`;

function resolveImport(files: Readonly<Record<string, string>>, from: string, specifier: string): string {
  const path = specifier.startsWith(".")
    ? new URL(specifier, `file:///${from}`).pathname.slice(1)
    : packageFolder(files, from, specifier) + specifier;
  const found = [path, `${path}.js`, `${path}/index.js`].find((candidate) => Object.hasOwn(files, candidate));
  if (!found) throw new Error(`${from} imports ${specifier}, which is not among the files`);
  // Otherwise a package could import the file of the app that holds the secrets.
  if (packageOf(from) !== APP && specifier.startsWith(".") && packageOf(found) !== packageOf(from)) {
    throw new Error(`Cannot isolate ${from}: ${specifier} leaves its package`);
  }
  return found;
}

/** The nearest node_modules folder that has the package, as Node finds it, even if the package lacks the file. */
function packageFolder(files: Readonly<Record<string, string>>, from: string, specifier: string): string {
  const [name] = /^(@[^/]+\/)?[^/]+/.exec(specifier) ?? [specifier];
  const parents = from.split("/").slice(0, -1);
  for (; parents.length > 0; parents.pop()) {
    if (parents.at(-1) === "node_modules") continue;
    const folder = `${parents.join("/")}/node_modules/`;
    if (Object.keys(files).some((file) => file.startsWith(`${folder}${name}/`) || file === `${folder}${name}.js`)) {
      return folder;
    }
  }
  return "node_modules/";
}
