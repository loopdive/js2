// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9316) The files of a program that is run from disk: what its modules link, and what an `import()` may load. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import {
  type ModuleType,
  MODULE_TYPES,
  typedModuleEncoding,
  typedModuleName,
  typedModuleSource,
} from "../shared/contracts/typed-module.js";
import { exactGlobalEvalCall } from "../eval-call-shape.js";
import { isImportExpression } from "../shared/import-calls.js";
import { constantStringValue } from "../shared/literal-string-value.js";
import { ts } from "../ts-api.js";

export interface ProgramFiles {
  readonly entry: string;
  /** The entry and the modules it links, by the name the compiler knows them under. */
  readonly linked: Record<string, string>;
  /** The modules only an `import()` can load. */
  readonly importable: Record<string, string>;
  /** The entry links a module, which can be itself. */
  readonly linksModules: boolean;
  /** The path of a linked file that does not exist: an error of the program, which one in its syntax comes before. */
  readonly missing?: string;
}

interface FileRequest {
  readonly path: string;
  readonly type?: ModuleType;
  /** The program's entry, run as a script. What imports the same file gets a module beside it. */
  readonly isScript?: boolean;
}

const parsed = (name: string, text: string): ts.SourceFile =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

const isRelative = (specifier: string): boolean => /^\.\.?\//.test(specifier);
const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();
const moduleTypeNamed = (name: string): ModuleType | undefined => MODULE_TYPES.find((type) => type === name);

function attributeType(attributes: ts.ImportAttributes | undefined): ModuleType | undefined {
  const type = attributes?.elements.find(({ name }) => name.text === "type")?.value;
  return type && ts.isStringLiteral(type) ? moduleTypeNamed(type.text) : undefined;
}

/** What `source` links, and what it may import when it runs: which file and type that is, only the run knows. */
function requests(source: ts.SourceFile, path: string): { linked: FileRequest[]; importable: FileRequest[] } {
  const at = (specifier: string): string => resolve(dirname(path), specifier);
  const linked = source.statements.flatMap((statement): FileRequest[] => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const { moduleSpecifier, attributes } = statement;
    if (!moduleSpecifier || !ts.isStringLiteral(moduleSpecifier) || !isRelative(moduleSpecifier.text)) return [];
    return [{ path: at(moduleSpecifier.text), type: attributeType(attributes) }];
  });

  const texts = new Set<string>();
  let importsAtRunTime = false;
  const visit = (node: ts.Node): void => {
    if (isImportExpression(node)) importsAtRunTime = true;
    if (ts.isStringLiteralLike(node)) texts.add(node.text);
    const evaluated = ts.isCallExpression(node) ? exactGlobalEvalCall(node)?.source : undefined;
    const code = evaluated && constantStringValue(evaluated);
    if (code !== undefined) visit(parsed(path, code));
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!importsAtRunTime) return { linked, importable: [] };
  const types = [...texts].map(moduleTypeNamed).filter((type) => type !== undefined);
  const importable = [...texts].filter(isRelative).flatMap((specifier): FileRequest[] => {
    const file = at(specifier);
    return isJavaScript(file) ? [{ path: file }] : types.map((type) => ({ path: file, type }));
  });
  return { linked, importable: importable.filter((request) => isFile(request.path)) };
}

const isJavaScript = (path: string): boolean => [".js", ".mjs"].includes(extname(path));

export const missingModule = (path: string): Error => new Error(`Cannot find module '${path}'`);

/** What a script is named, also in its errors, beside the module of the same file. */
const scriptBeside = (name: string): string => `${name} (script).js`;

/** Reads the program that starts at `entryPath`, a module or a script. */
export function readProgramFiles(entryPath: string, module: boolean): ProgramFiles {
  const entry = resolve(entryPath);
  if (!isFile(entry)) throw missingModule(entry);
  const linked = new Map<string, FileRequest & { text: string }>();
  const importable: typeof linked = new Map();
  const later: FileRequest[] = [];
  const key = ({ path, type, isScript }: FileRequest): string =>
    type ? typedModuleName(path, type) : isScript ? scriptBeside(path) : path;
  const entryRequest: FileRequest = { path: entry, isScript: !module };
  let missing: string | undefined;
  let linksEntry = false;
  const read = (request: FileRequest, files: typeof linked): void => {
    const name = key(request);
    if (linked.has(name) || importable.has(name)) return;
    if (!isFile(request.path)) {
      // What an `import()` loads fails when it runs, so a module it cannot find is left to the compiler.
      if (files === linked) missing ??= request.path;
      return;
    }
    const text = readFileSync(request.path, typedModuleEncoding(request.type));
    files.set(name, { ...request, text });
    if (request.type) return;
    const found = requests(parsed(request.path, text), request.path);
    later.push(...found.importable);
    for (const next of found.linked) {
      if (key(next) === key(entryRequest)) linksEntry = true;
      read(next, files);
    }
  };
  read(entryRequest, linked);
  // The list grows while it is walked.
  for (const request of later) read(request, importable);

  const root = commonDirectory([...linked.values(), ...importable.values()].map(({ path }) => path));
  const nameOf = (path: string): string => `./${relative(root, path).replaceAll("\\", "/")}`;
  const isModuleToo = !module && (linked.has(entry) || importable.has(entry));
  const entryName = isModuleToo ? scriptBeside(nameOf(entry)) : nameOf(entry);
  const named = (files: typeof linked): Record<string, string> =>
    Object.fromEntries(
      [...files.values()].map(({ path, type, isScript, text }) =>
        type
          ? [typedModuleName(nameOf(path), type), typedModuleSource(nameOf(path), text, type)]
          : [isScript ? entryName : nameOf(path), text],
      ),
    );
  return {
    entry: entryName,
    linked: named(linked),
    importable: named(importable),
    linksModules: linked.size > 1 || linksEntry || missing !== undefined,
    missing,
  };
}

function commonDirectory(paths: readonly string[]): string {
  let directory = dirname(paths[0]!);
  while (paths.some((path) => relative(directory, path).startsWith(".."))) directory = dirname(directory);
  return directory;
}
