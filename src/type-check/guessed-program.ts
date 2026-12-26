// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) What the exports of a library get from outside is unknown, as is what an import gives whose code is not there.
// This module adds to a program what it takes for granted about both: declarations where there are some, and otherwise
// that other code uses the exports as the library itself does. What the analysis then finds is a guess, right for as
// long as other code keeps to that.
import type ts from "typescript";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { isResolvedBinding, type ModuleExports } from "../ir/modules/module-export-resolution.js";
import { importSpecifier } from "../resolve/module-specifiers.js";
import { ts as api } from "../ts-api.js";
import type { Declarations } from "./declarations.js";
import { isPlain } from "./declared-values.js";
import { declaredModule, DeclaredUses, type ExportUse, GIVEN, UNKNOWN_VALUE } from "./declared-uses.js";
import { UndeclaredUses } from "./outside-use.js";
import type { SourceProgram } from "./program-files.js";

export interface Library {
  readonly entry: ts.SourceFile;
  readonly known: KnownTypes;
  readonly exports: ModuleExports;
  nameOfFile(source: ts.SourceFile): string;
}

/** No file of a program has this name. */
const OUTSIDE = "./js2 outside.mjs";

/** Undefined where nothing comes from outside. */
export function guessedProgram(program: SourceProgram, library: Library): SourceProgram | undefined {
  const words = new Set([...library.known.sources].flatMap(({ text }) => text.match(/[\w$]+/g) ?? []));
  const outside = usesOf(program, library, words);
  const modules = declaredModules(program, library, words);
  if (!outside && !modules) return undefined;
  return {
    files: { ...program.files, ...modules?.files, ...(outside && { [OUTSIDE]: outside }) },
    entry: outside ? OUTSIDE : program.entry,
    resolutions: modules?.resolutions ?? program.resolutions,
  };
}

/** Code that uses what the program exports. */
function usesOf(
  { entry: file, declared }: SourceProgram,
  { entry, known, exports }: Library,
  words: ReadonlySet<string>,
): string | undefined {
  const names = exports.exportedNames(entry);
  if (names.length === 0) return undefined;
  const locals = new Map(names.map((name, index) => [name, `export${index}`]));
  const declaredUses = declared?.entry && new DeclaredUses(declared.entry, locals, words);
  const undeclaredUses = new UndeclaredUses(known);
  const uses = [...locals].map(([name, local]): ExportUse => {
    const use = declaredUses?.of(name, local);
    if (use) return use;
    const declaration = exports.resolve(entry, name);
    return isResolvedBinding(declaration) ? undeclaredUses.of(local, declaration) : { results: [], calls: [] };
  });
  const imports = [...locals].map(([name, local]) => `${isPlain(name) ? name : JSON.stringify(name)} as ${local}`);
  return [
    `import { ${imports.join(", ")} } from ${JSON.stringify(file)};`,
    UNKNOWN_VALUE,
    ...(declaredUses?.makers ?? []),
    `for (const ${GIVEN} of [${uses.flatMap(({ results }) => results).join(", ")}]) {`,
    ...uses.flatMap(({ calls }) => calls.map((call) => `${call};`)),
    "}",
  ].join("\n");
}

/** A module for each one that is declared and whose code is not there. */
function declaredModules(
  { declared, resolutions }: SourceProgram,
  { known: { sources }, nameOfFile }: Library,
  words: ReadonlySet<string>,
): Pick<SourceProgram, "files" | "resolutions"> | undefined {
  const modules = new Map<Declarations, { readonly file: string; readonly names: Set<string> }>();
  const found: Record<string, Record<string, string>> = { ...resolutions };
  for (const source of sources) {
    const importer = nameOfFile(source);
    for (const statement of source.statements) {
      const specifier = importSpecifier(statement);
      const declarations = specifier === undefined ? undefined : declared?.imports[importer]?.[specifier];
      if (!declarations) continue;
      if (!modules.has(declarations))
        modules.set(declarations, { file: `./js2 declared ${modules.size}.mjs`, names: new Set() });
      const { file, names } = modules.get(declarations)!;
      for (const name of importedNames(statement) ?? exportedNames(declarations)) names.add(name);
      found[importer] = { ...found[importer], [specifier!]: file };
    }
  }
  if (modules.size === 0) return undefined;
  const files = [...modules].map(([declarations, { file, names }]) => [
    file,
    declaredModule(declarations, names, words),
  ]);
  return { files: Object.fromEntries(files), resolutions: found };
}

const exportedNames = ({ checker, module }: Declarations): string[] =>
  checker.getExportsOfModule(module).map(({ name }) => name);

/** What the statement asks its module for by name; undefined where it asks for all. */
function importedNames(statement: ts.Statement): string[] | undefined {
  const names = (elements: ts.NodeArray<ts.ImportOrExportSpecifier>): string[] =>
    elements.map(({ name, propertyName }) => (propertyName ?? name).text);
  if (api.isExportDeclaration(statement)) {
    const { exportClause } = statement;
    return exportClause && api.isNamedExports(exportClause) ? names(exportClause.elements) : undefined;
  }
  const { name, namedBindings } = (statement as ts.ImportDeclaration).importClause ?? {};
  if (namedBindings && api.isNamespaceImport(namedBindings)) return undefined;
  return [...(name ? ["default"] : []), ...(namedBindings ? names(namedBindings.elements) : [])];
}
