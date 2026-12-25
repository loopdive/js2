// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Joins Node's modules to a program that imports them: one file with Node's library for all of them, so that they share
 * what they load, and a file for each module that exports its members.
 */
import { LOADER_EXPORT } from "../cjs-module-loader.js";
import {
  normalizeMultiFileName,
  type ProjectModuleResolutions,
  stripMultiFileExtension,
} from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";
import { MEMBERS } from "./generated/node-files.js";
import { libraryText } from "./library-text.js";
import { addUse, type ModuleUses, moduleUsesOf } from "./outline.js";
import { MODULE_TYPES } from "./module-types.js";
import { SHIPPED_LIBRARY } from "./shipped-library.js";
import { LIBRARY_FILE, moduleFile, shippedModule } from "./shipped-modules.js";

interface NodeImport {
  readonly specifier: ts.StringLiteral;
  readonly id: string;
  /** What the file takes of the module, by all its imports of that name. */
  readonly members: ReadonlySet<string> | "all";
  /** The members it exports to the file. */
  readonly names: readonly string[];
  /** Whether it is erased, as `import type` is, so that nothing of the module runs for it. */
  readonly typeOnly: boolean;
}

/** What a program takes of one module. */
interface TakenModule {
  readonly names: ReadonlySet<string>;
  readonly typeOnly: boolean;
}

/** The files of a program and which of them each import with a specifier of its own means. */
export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  /** Of a program whose imports were resolved on disk. In any other, a file `path.ts` answers `import "path"`. */
  readonly resolutions?: ProjectModuleResolutions;
}

type ModuleStatement = ts.ImportDeclaration | ts.ExportDeclaration;

const namedElements = (statement: ModuleStatement): readonly (ts.ImportSpecifier | ts.ExportSpecifier)[] => {
  const names = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
  return names && (ts.isNamedImports(names) || ts.isNamedExports(names)) ? names.elements : [];
};

/** The members of the module `id` that `statement` needs as exports: those `members` has for a namespace, none for the default alone. */
function takenNames(statement: ModuleStatement, id: string, members: NodeImport["members"]): readonly string[] {
  const namespace = ts.isImportDeclaration(statement)
    ? statement.importClause?.namedBindings && ts.isNamespaceImport(statement.importClause.namedBindings)
    : !statement.exportClause || ts.isNamespaceExport(statement.exportClause);
  if (namespace) return members === "all" ? MEMBERS[id]! : [...members];
  return namedElements(statement)
    .map(({ propertyName, name }) => (propertyName ?? name).text)
    .filter((name) => name !== "default");
}

function isTypeOnly(statement: ModuleStatement): boolean {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause?.isTypeOnly) return true;
  if (clause && ts.isImportClause(clause) && clause.name) return false;
  const elements = namedElements(statement);
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

/** The imports of Node's modules in the file `name` that nothing else in the program answers. */
function nodeImports(name: string, { files, resolutions }: ProgramFiles): NodeImport[] {
  const answered = (specifier: string): boolean =>
    resolutions
      ? specifier in (resolutions[name] ?? {})
      : Object.keys(files).some((file) => stripMultiFileExtension(normalizeMultiFileName(file)) === specifier);
  const source = ts.createSourceFile(name, files[name]!, ts.ScriptTarget.Latest, false);
  let uses: ModuleUses | undefined;
  return source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier: specifier } = statement;
    if (!specifier || !ts.isStringLiteral(specifier) || answered(specifier.text)) return [];
    const id = shippedModule(specifier.text);
    if (id === undefined) return [];
    uses ??= moduleUsesOf(name, files[name]!);
    const members = uses.get(specifier.text) ?? new Set();
    return [{ specifier, id, members, names: takenNames(statement, id, members), typeOnly: isTypeOnly(statement) }];
  });
}

const moduleText = (id: string, { names, typeOnly }: TakenModule): string =>
  [
    "// @ts-nocheck",
    ...(typeOnly ? [] : [`import { load } from ${JSON.stringify(LIBRARY_FILE)};`]),
    MODULE_TYPES[id] ?? "/** @typedef {any} Module */",
    `const nodeModule = /** @type {Module} */ (${typeOnly ? "{}" : `load(${JSON.stringify(id)})`});`,
    "export default nodeModule;",
    ...(names.has(LOADER_EXPORT) ? [`export const ${LOADER_EXPORT} = () => nodeModule;`] : []),
    ...[...names]
      .filter((name) => MEMBERS[id]!.includes(name))
      .flatMap((name, index) => [
        `const member${index} = nodeModule.${name};`,
        `export { member${index} as ${name} };`,
      ]),
    "",
  ].join("\n");

/**
 * The checker takes `node:` in a text for a program that runs in Node, so that an import says `node|path`: a name of the
 * same length, which keeps the places of errors.
 */
const withoutScheme = (specifier: string): string => specifier.replace(/^node:/, "node|");

/** `program`, whose imports of Node's modules now mean the files that stand for them, with those files. */
export function joinNodeModules(program: ProgramFiles): ProgramFiles {
  const taken = new Map<string, TakenModule>();
  const uses: ModuleUses = new Map();
  const files = { ...program.files };
  const resolutions = { ...program.resolutions };
  for (const [name, text] of Object.entries(program.files))
    for (const { specifier, id, members, names, typeOnly } of nodeImports(name, program)) {
      if (!typeOnly) addUse(uses, id, members);
      const known = taken.get(id);
      taken.set(id, {
        names: new Set([...(known?.names ?? []), ...names]),
        typeOnly: typeOnly && known?.typeOnly !== false,
      });
      const start = specifier.end - specifier.text.length - 1;
      files[name] = files[name]!.slice(0, start) + withoutScheme(specifier.text) + text.slice(specifier.end - 1);
      resolutions[name] = { ...resolutions[name], [withoutScheme(specifier.text)]: moduleFile(id) };
    }
  if (taken.size === 0) return program;
  for (const [id, module] of taken) files[moduleFile(id)] = moduleText(id, module);
  if (uses.size > 0) {
    const words = new Set(Object.values(program.files).flatMap((text) => text.match(/[\w$]+/g) ?? []));
    const library = libraryText(SHIPPED_LIBRARY, uses, (name) => words.has(name));
    files[LIBRARY_FILE] = `// @ts-nocheck\nconst load = (${library})([], "/");\nexport { load };\n`;
  }
  return { files, resolutions };
}
