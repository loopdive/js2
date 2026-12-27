// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10175) A module that a ShadowRealm imports (`importValue`), as code of the function of the texts for other realms
 * (`realm-code-text.ts`): a strict function whose variables are the module's, and whose answer has its exports.
 */
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { scriptGlobalLexicalNames } from "../../shared/script-lexical-names.js";
import { ts } from "../../ts-api.js";
import { seesRealmCode } from "./realm-eval-code.js";
import { freeNames, type ScriptNames } from "./realm-script-names.js";

/** What the library gives a realm's `eval` for the module `specifier`: a text that no program has. */
export const importedModule = (specifier: string): string => `js2wasm module: ${specifier}`;

/** Exported names, each with the variable that holds it. */
type Exports = Map<string, string>;

/**
 * The code that runs the module `text` and answers an object with its exports. None for a module with an import or a
 * default export, for one that awaits outside its functions, for one that reaches a name that the Script binds, and for
 * one with a direct eval that would see the function around the code.
 */
export function moduleCode(bound: ScriptNames, fileName: string, text: string): string | undefined {
  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const own = new Set([
    ...scriptGlobalDeclarations(file).names,
    ...scriptGlobalLexicalNames(file).map((name) => name.text),
  ]);
  if (freeNames(file).some(({ text }) => !own.has(text) && bound.has(text)) || needsModule(file) || seesRealmCode(file))
    return undefined;
  const exports: Exports = new Map();
  let code = "";
  for (const statement of file.statements) {
    const inFunction = withoutExport(file, statement, exports);
    if (inFunction === undefined) return undefined;
    code += `${inFunction}\n`;
  }
  const members = [...exports].map(([name, variable]) => `get ${JSON.stringify(name)}() { return ${variable}; }`);
  return `return (function () { "use strict";\n${code}return { __proto__: null, ${members.join(", ")} }; })();`;
}

/** Whether `node` holds what only a module can: `import.meta`, an `import()`, an `await` outside its functions. */
const needsModule = (node: ts.Node, isInFunction = false): boolean =>
  node.kind === ts.SyntaxKind.ImportKeyword ||
  (!isInFunction && (ts.isAwaitExpression(node) || (ts.isForOfStatement(node) && node.awaitModifier !== undefined))) ||
  ts.forEachChild(node, (child) => needsModule(child, isInFunction || ts.isFunctionLike(node))) === true;

/** The text of `statement` as one of a function, whose exports join `exports`; undefined where it has no such text. */
function withoutExport(file: ts.SourceFile, statement: ts.Statement, exports: Exports): string | undefined {
  if (ts.isImportDeclaration(statement) || ts.isExportAssignment(statement)) return undefined;
  if (ts.isExportDeclaration(statement)) {
    const { exportClause, moduleSpecifier } = statement;
    if (moduleSpecifier || !exportClause || !ts.isNamedExports(exportClause)) return undefined;
    for (const { name, propertyName } of exportClause.elements) exports.set(name.text, (propertyName ?? name).text);
    // What follows starts a statement of its own.
    return ";";
  }
  const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
  const [exported] = modifiers.filter(({ kind }) => kind === ts.SyntaxKind.ExportKeyword);
  if (!exported) return statement.getText(file);
  if (modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) return undefined;
  for (const name of declaredNames(statement)) exports.set(name, name);
  return file.text.slice(exported.end, statement.end);
}

function declaredNames(statement: ts.Statement): readonly string[] {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) return [statement.name!.text];
  const namesOf = (name: ts.BindingName): readonly string[] =>
    ts.isIdentifier(name)
      ? [name.text]
      : name.elements.flatMap((element) => (ts.isBindingElement(element) ? namesOf(element.name) : []));
  return (statement as ts.VariableStatement).declarationList.declarations.flatMap(({ name }) => namesOf(name));
}
