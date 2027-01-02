// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9520) What a Python file imports from a TypeScript file: its functions and classes as Python would declare them. */
import { refuse } from "../../packages/frontend-python/src/diagnostics.js";
import type { Definition, ImportedNames, Node } from "../../packages/frontend-python/src/syntax.js";
import type { ImportedFile } from "../../packages/frontend-python/src/imported/facade.js";
import { normalizeMultiFileName, stripMultiFileExtension } from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";
import type { ProgramFiles } from "./python-files.js";
import { specifierOf } from "./python-imports.js";
import { classDefinition } from "./python-typescript-classes.js";
import { type Described, has, Signatures } from "./python-typescript-signatures.js";

const TYPESCRIPT = /\.[cm]?tsx?$/;
const moduleKey = (file: string): string => stripMultiFileExtension(normalizeMultiFileName(file));

/** The TypeScript file that `module` means in the Python file `importer`. */
export function typeScriptFile(
  { module }: Pick<ImportedNames, "module">,
  importer: string,
  { files, resolutions }: ProgramFiles,
): string | undefined {
  const specifier = specifierOf({ module });
  if (specifier.endsWith("/")) return undefined;
  const wanted = ["", "/index"].map((end) => moduleKey(`${normalizeMultiFileName(importer)}/../${specifier}${end}`));
  const target =
    resolutions?.[importer]?.[specifier] ??
    Object.keys(files).find((file) => TYPESCRIPT.test(file) && wanted.includes(moduleKey(file)));
  return target !== undefined && TYPESCRIPT.test(target) ? target : undefined;
}

/** What `statement` in the Python file `importer` imports. */
export function importedFile(
  statement: ImportedNames,
  importer: string,
  { files, resolutions }: ProgramFiles,
): ImportedFile {
  const specifier = specifierOf(statement);
  const place = normalizeMultiFileName(importer);
  const target =
    typeScriptFile(statement, importer, { files, resolutions }) ??
    refuse(`the module '${statement.module}' is not supported: there is no TypeScript file for it`, statement);
  const source = ts.createSourceFile(target, files[target]!, ts.ScriptTarget.Latest, true);
  const file = new TypeScriptExports(source, (from) => normalizeMultiFileName(`${target}/../${from}`) === place);
  const imported = statement.names.map((each) => {
    const found = file.exported(each.name) ?? refuse(`${target} exports no function or class '${each.name}'`, each);
    return { ...each, found };
  });
  for (const { found, local } of imported) if (ts.isClassDeclaration(found)) file.types.set(found.name!.text, local);
  const definitions = imported.map(({ found, name, local, position }) => {
    const definition = file.define(found, local, { position });
    return typeof definition === "string"
      ? refuse(`Python cannot use '${name}' of ${target}: ${definition}`, {
          position,
        })
      : definition;
  });
  return { specifier, names: statement.names, definitions };
}

type Exported = ts.ClassDeclaration | ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

class TypeScriptExports {
  /** The classes that Python knows, from their names in the file to those in Python. */
  readonly types = new Map<string, string>();

  constructor(
    private readonly file: ts.SourceFile,
    /** Whether a specifier names the Python file that imports this one. */
    isImporter: (specifier: string) => boolean,
  ) {
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !isImporter((statement.moduleSpecifier as ts.StringLiteral).text))
        continue;
      const names = statement.importClause?.namedBindings;
      if (names && ts.isNamedImports(names))
        for (const { name, propertyName } of names.elements) this.types.set(name.text, (propertyName ?? name).text);
    }
  }

  exported(name: string): Exported | undefined {
    const { statements } = this.file;
    const listed = statements.flatMap((statement) =>
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
        ? statement.exportClause.elements.filter(({ isTypeOnly }) => !isTypeOnly)
        : [],
    );
    const renamed = listed.find((each) => each.name.text === name);
    const own = renamed ? (renamed.propertyName ?? renamed.name).text : name;
    // The last of several declarations is the one with the body.
    return statements.flatMap((statement) => this.declared(statement, own, renamed !== undefined)).at(-1);
  }

  private declared(statement: ts.Statement, name: string, isListed: boolean): readonly Exported[] {
    if (has(statement, ts.SyntaxKind.DeclareKeyword)) return [];
    if (!isListed && !has(statement, ts.SyntaxKind.ExportKeyword)) return [];
    if (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement))
      return statement.name?.text === name && !has(statement, ts.SyntaxKind.DefaultKeyword) ? [statement] : [];
    if (!ts.isVariableStatement(statement)) return [];
    return statement.declarationList.declarations.flatMap(({ name: declared, initializer }) =>
      ts.isIdentifier(declared) &&
      declared.text === name &&
      initializer &&
      (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
        ? [initializer]
        : [],
    );
  }

  define(found: Exported, local: string, at: Node): Described<Definition> {
    const signatures = new Signatures(this.types, at);
    if (ts.isClassDeclaration(found)) return classDefinition(found, local, signatures);
    const foreign = {
      use: (args: readonly string[]) => `$_${local}(${args.join(", ")})`,
      result: `what ${local}() returns`,
    };
    return signatures.function(found, local, [], foreign);
  }
}
