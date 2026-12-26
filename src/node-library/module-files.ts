// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Joins Node's modules to a program that imports them: one file with Node's library for all of them, so that they share
 * what they load, and a file for each module that exports its members.
 */
import { LOADER_EXPORT } from "../shared/contracts/cjs-loader-abi.js";
import {
  normalizeMultiFileName,
  type ProjectModuleResolutions,
  stripMultiFileExtension,
} from "../checker/multi-file-paths.js";
import { ts } from "../ts-api.js";
import { commandProcess, usesProcess } from "./command-process.js";
import { MEMBERS } from "./generated/node-files.js";
import { libraryText } from "./library-text.js";
import {
  elementMember,
  isModuleStatement,
  type ModuleStatement,
  namedElements,
  wholeNames,
  takesNamespace,
} from "./module-statements.js";
import { PROCESS } from "./module-names.js";
import { addUse, type ModuleUses, moduleUsesOf } from "./outline.js";
import { MODULE_TYPES } from "./module-types.js";
import { type ProvidedModule, suffices } from "./provided-modules.js";
import { SHIPPED_LIBRARY, WASI_LIBRARY } from "./shipped-library.js";
import { LIBRARY_FILE, mayReadProcess, moduleFile, shippedModule } from "./shipped-modules.js";

interface NodeImport {
  readonly source: ts.SourceFile;
  /** Absent for a file that reads the global `process`. */
  readonly specifier?: ts.StringLiteral;
  readonly id: string;
  /** What the file takes of the module, by all its imports of that name. */
  readonly members: ReadonlySet<string> | "all";
  /** The members it exports to the file by name. */
  readonly names: readonly string[];
  /** Whether it takes a namespace and uses it as a value. */
  readonly whole: boolean;
  /** Whether it is erased, as `import type` is, so that nothing of the module runs for it. */
  readonly typeOnly: boolean;
}

/** What a program takes of one module. */
interface TakenModule {
  readonly names: ReadonlySet<string>;
  /** Whether a namespace of it is used as a value. */
  readonly whole: boolean;
  readonly typeOnly: boolean;
}

/** The files of a program and which of them each import with a specifier of its own means. */
export interface ProgramFiles {
  readonly files: Readonly<Record<string, string>>;
  /** Of a program whose imports were resolved on disk. In any other, a file `path.ts` answers `import "path"`. */
  readonly resolutions?: ProjectModuleResolutions;
}

export interface NodeImportOptions {
  /**
   * For a WASI command: what its environment has of the module by itself, or undefined for a module it has not. Node's own
   * module stands where the program takes more.
   */
  readonly provided?: (specifier: string) => ProvidedModule | undefined;
}

/** The members that `statement` takes by name; a namespace takes those that are read of it. */
function takenNames(statement: ModuleStatement, members: NodeImport["members"]): readonly string[] {
  if (takesNamespace(statement)) return members === "all" ? [] : [...members];
  return namedElements(statement)
    .map(elementMember)
    .filter((name) => name !== "default");
}

function isTypeOnly(statement: ModuleStatement): boolean {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause?.isTypeOnly) return true;
  if (clause && ts.isImportClause(clause) && clause.name) return false;
  const elements = namedElements(statement);
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

/** Whether `name` is a top-level name of the file. */
const declares = (source: ts.SourceFile, name: string): boolean =>
  source.statements.some((statement) =>
    ts.isImportDeclaration(statement)
      ? [...wholeNames(statement), ...namedElements(statement).map((element) => element.name.text)].includes(name)
      : ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.some((declaration) => declaration.name.getText(source) === name)
        : (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name,
  );

/** The imports of Node's modules in the file `name` that nothing else in the program answers, the global `process` as one. */
function nodeImports(name: string, { files, resolutions }: ProgramFiles, isCommand: boolean): NodeImport[] {
  const answered = (specifier: string): boolean =>
    resolutions
      ? specifier in (resolutions[name] ?? {})
      : Object.keys(files).some((file) => stripMultiFileExtension(normalizeMultiFileName(file)) === specifier);
  const source = ts.createSourceFile(name, files[name]!, ts.ScriptTarget.Latest, true);
  let uses: ModuleUses | undefined;
  const imports = source.statements.flatMap((statement): NodeImport[] => {
    if (!isModuleStatement(statement)) return [];
    const { moduleSpecifier: specifier } = statement;
    if (!specifier || !ts.isStringLiteral(specifier) || answered(specifier.text)) return [];
    const id = shippedModule(specifier.text, isCommand);
    if (id === undefined) return [];
    uses ??= moduleUsesOf(name, files[name]!);
    const members = uses.get(specifier.text)!;
    return [
      {
        source,
        specifier,
        id,
        members,
        names: takenNames(statement, members),
        whole: members === "all" && takesNamespace(statement),
        typeOnly: isTypeOnly(statement),
      },
    ];
  });
  if (!isCommand || !mayReadProcess({ [name]: files[name]! }) || declares(source, PROCESS)) return imports;
  const members = (uses ?? moduleUsesOf(name, files[name]!)).get(PROCESS);
  if (members === undefined) return imports;
  return [...imports, { source, id: PROCESS, members, names: [], whole: false, typeOnly: false }];
}

/** `imports` without those of a module that the environment has with all that they take of it. */
function notProvided<Import extends NodeImport>(
  imports: readonly Import[],
  provided: NodeImportOptions["provided"],
): readonly Import[] {
  if (provided === undefined) return imports;
  const beyond = imports.filter(({ id, members, source }) => {
    const own = provided(id);
    return own === undefined || !suffices(own, members, source);
  });
  const ids = new Set(beyond.map(({ id }) => id));
  if ([...ids].some(usesProcess)) ids.add(PROCESS);
  return imports.filter(({ id }) => ids.has(id));
}

function moduleText(id: string, { names, whole, typeOnly }: TakenModule): string {
  const members = MEMBERS[id]!.flatMap((name): [string, string][] => {
    if (names.has(name)) return [[name, `nodeModule.${name}`]];
    return whole ? [[name, `memberOf("${name}")`]] : [];
  });
  return [
    "// @ts-nocheck",
    ...(typeOnly ? [] : [`import { load } from ${JSON.stringify(LIBRARY_FILE)};`]),
    MODULE_TYPES[id] ?? "/** @typedef {any} Module */",
    `const nodeModule = /** @type {Module} */ (${typeOnly ? "{}" : `load(${JSON.stringify(id)})`});`,
    "export default nodeModule;",
    ...(names.has(LOADER_EXPORT) ? [`export const ${LOADER_EXPORT} = () => nodeModule;`] : []),
    // A namespace reads every member, also one that the program names nowhere and whose module it therefore lacks.
    ...(whole ? ["const memberOf = (name) => { try { return nodeModule[name]; } catch { return undefined; } };"] : []),
    ...members.flatMap(([name, value], index) => [
      `const member${index} = ${value};`,
      `export { member${index} as ${name} };`,
    ]),
    "",
  ].join("\n");
}

/**
 * The checker takes `node:` in a text for a program that runs in Node, so that an import says `node|path`: a name of the
 * same length, which keeps the places of errors.
 */
const withoutScheme = (specifier: string): string => specifier.replace(/^node:/, "node|");

/** `program`, whose imports of Node's modules now mean the files that stand for them, with those files. */
export function joinNodeModules(program: ProgramFiles, options?: NodeImportOptions): ProgramFiles {
  const taken = new Map<string, TakenModule>();
  const uses: ModuleUses = new Map();
  const files = { ...program.files };
  const resolutions = { ...program.resolutions };
  const isCommand = options?.provided !== undefined;
  const imports = Object.keys(program.files).flatMap((file) =>
    nodeImports(file, program, isCommand).map((taking) => ({ file, ...taking })),
  );
  for (const { file, specifier, id, members, names, whole, typeOnly } of notProvided(imports, options?.provided)) {
    if (!typeOnly) addUse(uses, id, members);
    const known = taken.get(id);
    taken.set(id, {
      names: new Set([...(known?.names ?? []), ...names]),
      whole: whole || known?.whole === true,
      typeOnly: typeOnly && known?.typeOnly !== false,
    });
    if (specifier === undefined) {
      // At the end, which keeps the places of errors.
      files[file] += `\nimport ${id} from "${withoutScheme(`node:${id}`)}";\n`;
      resolutions[file] = { ...resolutions[file], [withoutScheme(`node:${id}`)]: moduleFile(id) };
      continue;
    }
    const start = specifier.end - specifier.text.length - 1;
    files[file] =
      files[file]!.slice(0, start) + withoutScheme(specifier.text) + program.files[file]!.slice(specifier.end - 1);
    resolutions[file] = { ...resolutions[file], [withoutScheme(specifier.text)]: moduleFile(id) };
  }
  if (taken.size === 0) return program;
  for (const [id, module] of taken) files[moduleFile(id)] = moduleText(id, module);
  if (uses.size > 0) {
    const words = new Set(Object.values(program.files).flatMap((text) => text.match(/[\w$]+/g) ?? []));
    const library = isCommand ? WASI_LIBRARY : SHIPPED_LIBRARY;
    const ownProcess = isCommand ? commandProcess(uses) : undefined;
    const taking = new Map([...(ownProcess?.modules ?? []), ...uses]);
    const text = libraryText(library, taking, (name) => words.has(name), ownProcess?.parts);
    const setUp = ownProcess?.setUp(library, "load") ?? "";
    files[LIBRARY_FILE] = `// @ts-nocheck\nconst load = (${text})([], "/");\n${setUp}export { load };\n`;
  }
  return { files, resolutions };
}
