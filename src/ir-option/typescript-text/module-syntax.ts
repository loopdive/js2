// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) The imports and exports of a TypeScript file as JavaScript has them. */
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { TextEdits } from "./text-edits.js";

/** `import a = require("b")` and `export = a`, which a module of the language has no form for. */
export const isCommonJsSyntax = (node: ts.Node): boolean =>
  (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) ||
  (ts.isExportAssignment(node) && node.isExportEquals === true);

/** Whether code in the scope of the declared `name` has it as a value. Any file can read what a script declares. */
export function isRead(name: ts.Identifier): boolean {
  if (ts.isSourceFile(name.parent.parent) && !ts.isExternalModule(name.parent.parent)) return true;
  const reads = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === name.text && node !== name && isLeftOfName(node)) ||
    forEachChild(node, reads) === true;
  return reads(name.parent.parent);
}

/** Whether `name` reads a variable, also as the first name of `import a = name.b`. */
function isLeftOfName(name: ts.Identifier): boolean {
  let whole: ts.Node = name;
  while (ts.isQualifiedName(whole.parent) && whole.parent.left === whole) whole = whole.parent;
  return ts.isImportEqualsDeclaration(whole.parent) || ts.isExportSpecifier(name.parent) || isValueReference(name);
}

/** `{ a, type B }` without what is gone. */
function keepElements(list: ts.NamedExports | ts.NamedImports, erased: ReadonlySet<ts.Node>, edits: TextEdits): void {
  const kept = (list.elements as ts.NodeArray<ts.ImportOrExportSpecifier>).filter((element) => !erased.has(element));
  if (kept.length < list.elements.length)
    edits.replace(edits.startOf(list), list.end, `{ ${kept.map((element) => element.getText()).join(", ")} }`);
}

/** Takes the names that are gone out of an import or an export that stays. */
export function keepNames(
  node: ts.ImportDeclaration | ts.ExportDeclaration,
  erased: ReadonlySet<ts.Node>,
  edits: TextEdits,
): void {
  if (ts.isImportDeclaration(node)) keepBindings(node.importClause, erased, edits);
  else if (node.exportClause && ts.isNamedExports(node.exportClause)) keepElements(node.exportClause, erased, edits);
}

function keepBindings(clause: ts.ImportClause | undefined, erased: ReadonlySet<ts.Node>, edits: TextEdits): void {
  const bindings = clause?.namedBindings;
  if (!clause || !bindings) return;
  const isGone = ts.isNamespaceImport(bindings)
    ? erased.has(bindings)
    : bindings.elements.every((element) => erased.has(element));
  if (isGone) {
    edits.replace(clause.name!.end, clause.end, "");
    return;
  }
  if (ts.isNamedImports(bindings)) keepElements(bindings, erased, edits);
  if (clause.name && erased.has(clause.name)) edits.replace(edits.startOf(clause), edits.startOf(bindings), "");
}

/** What `import(name)` asks for at run time, for a file that is JavaScript now. */
const RENAMED_AT_RUN_TIME =
  '((name) => typeof name === "string" && /^\\.\\.?\\//.test(name) ? name.replace(/(?<!\\.d)\\.(m?)tsx?$/, ".$1js") : name)(';

/** Leads the name of a file of the program to its JavaScript. */
export function renameModule(
  specifier: ts.Expression | undefined,
  javaScriptName: (name: string) => string,
  edits: TextEdits,
): void {
  if (!specifier) return;
  const start = edits.startOf(specifier);
  if (ts.isStringLiteralLike(specifier)) {
    const name = specifier.text;
    const renamed = name.startsWith(".") ? javaScriptName(name) : name;
    if (renamed !== name) edits.replace(start, specifier.end, JSON.stringify(renamed));
    return;
  }
  edits.insert(start, RENAMED_AT_RUN_TIME);
  edits.insert(specifier.end, ")");
}
