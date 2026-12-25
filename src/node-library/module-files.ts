// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Joins Node's modules to a program that imports them: one file with Node's library for all of them, so that they share
 * what they load, and a file for each module that exports its members.
 */
import type { ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";
import { MEMBERS } from "./generated/node-files.js";
import { libraryText } from "./library-text.js";
import { MODULE_TYPES } from "./module-types.js";
import { SHIPPED_LIBRARY } from "./shipped-library.js";
import { LIBRARY_FILE, moduleFile, shippedModule } from "./shipped-modules.js";

interface NodeImport {
  readonly specifier: ts.StringLiteral;
  readonly id: string;
  /** The members it takes by name. */
  readonly names: readonly string[];
}

/** The members of the module `id` that `statement` takes: every one for a namespace, none for the default alone. */
function takenNames(statement: ts.ImportDeclaration | ts.ExportDeclaration, id: string): readonly string[] {
  const names = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
  if (!names) return ts.isImportDeclaration(statement) ? [] : MEMBERS[id]!;
  if (!ts.isNamedImports(names) && !ts.isNamedExports(names)) return MEMBERS[id]!;
  return names.elements
    .map(({ propertyName, name }) => (propertyName ?? name).text)
    .filter((name) => name !== "default");
}

/** The imports of Node's modules in `text` that `answered`, the edges a package graph has for the file, leaves open. */
function nodeImports(name: string, text: string, answered: Readonly<Record<string, string>>): NodeImport[] {
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false).statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier: specifier } = statement;
    if (!specifier || !ts.isStringLiteral(specifier) || specifier.text in answered) return [];
    const id = shippedModule(specifier.text);
    return id === undefined ? [] : [{ specifier, id, names: takenNames(statement, id) }];
  });
}

const moduleText = (id: string, names: ReadonlySet<string>): string =>
  [
    "// @ts-nocheck",
    `import { load } from ${JSON.stringify(LIBRARY_FILE)};`,
    MODULE_TYPES[id] ?? "/** @typedef {any} Module */",
    `const nodeModule = /** @type {Module} */ (load(${JSON.stringify(id)}));`,
    "export default nodeModule;",
    ...[...names]
      .filter((name) => MEMBERS[id]!.includes(name))
      .flatMap((name, index) => [
        `const member${index} = nodeModule.${name};`,
        `export { member${index} as ${name} };`,
      ]),
    "",
  ].join("\n");

/** `files`, whose imports of Node's modules now name the files that stand for them, with those files. */
export function joinNodeModules(
  files: Readonly<Record<string, string>>,
  resolutions: ProjectModuleResolutions = {},
): Record<string, string> {
  const names = new Map<string, Set<string>>();
  const joined = Object.entries(files).map(([name, text]) => {
    let rewritten = text;
    for (const { specifier, id, names: taken } of nodeImports(name, text, resolutions[name] ?? {}).reverse()) {
      names.set(id, new Set([...(names.get(id) ?? []), ...taken]));
      const start = specifier.end - `"${specifier.text}"`.length;
      rewritten = rewritten.slice(0, start) + JSON.stringify(moduleFile(id)) + rewritten.slice(specifier.end);
    }
    return [name, rewritten] as const;
  });
  if (names.size === 0) return { ...files };
  const words = new Set(Object.values(files).flatMap((text) => text.match(/[\w$]+/g) ?? []));
  const library = libraryText(SHIPPED_LIBRARY, [...names.keys()], (name) => words.has(name));
  return Object.fromEntries([
    ...joined,
    [LIBRARY_FILE, `// @ts-nocheck\nconst load = (${library})([], "/");\nexport { load };\n`],
    ...[...names].map(([id, members]) => [moduleFile(id), moduleText(id, members)]),
  ]);
}
