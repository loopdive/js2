// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11065) A `require` of a name that the program computes. A program that has files when it runs looks for the name as
// Node does, and loads a JSON file, which needs no compiler. Any other answer would need one: the program ends by name.

import { LOADER_EXPORT } from "./contracts/cjs-loader-abi.js";

/** What `require` does with a name that no linked module has. */
export const COMPUTED_NAME = "require of a computed name";

/** What `require.resolve` does with a name that the program computes. */
export const COMPUTED_RESOLVE = "require.resolve of a computed name";

/** The specifier under which a file imports the functions of {@link runTimeFiles}. */
export const FILES_SPECIFIER = "cjs:files";

/** The uses of `require` that files answer, to the function that does. It answers undefined where it cannot. */
export const RUN_TIME_LOOKUPS: ReadonlyMap<string, string> = new Map([
  [COMPUTED_NAME, "loadData"],
  [COMPUTED_RESOLVE, "findFile"],
]);

/** The function `name` of a file known as `filename`, which asks `lookup` and runs `abort` where that has no answer. */
export function lookupFunction(name: string, lookup: string, filename: string | undefined, abort: string): string {
  const from = filename === undefined ? "undefined" : JSON.stringify(filename);
  return `import { ${lookup} as ${name}_lookup } from ${JSON.stringify(FILES_SPECIFIER)};
function ${name}_abort() {
  ${abort}
}
function ${name}(id) {
  const found = ${name}_lookup(id, ${from});
  return found === undefined ? ${name}_abort() : found;
}
`;
}

/** The module of the program with the specifier `specifier`, which has the name `filename` when the program runs. */
export interface ProgramModule {
  readonly filename: string;
  readonly specifier: string;
  readonly isData: boolean;
}

/** The modules by which a program reads files itself. Only then are the lookups worth Node's library for files. */
export const FILE_MODULES: readonly string[] = ["fs", "node:fs", "fs/promises", "node:fs/promises"];

/** The module with the lookups of a program that reads no files itself. They have no answer. */
export const NO_FILES = "export const findFile = () => undefined;\nexport const loadData = findFile;\n";

/**
 * The module with the lookups. The program's own `modules` are no files when it runs. `mains`: the folders with a
 * package.json that names a main file, and that name.
 */
export const runTimeFiles = (modules: readonly ProgramModule[], mains: ReadonlyMap<string, string>): string => {
  const data = modules.filter(({ isData }) => isData);
  const imports = data.map(
    ({ specifier }, index) => `import { ${LOADER_EXPORT} as load${index} } from ${JSON.stringify(specifier)};\n`,
  );
  const loaders = data.map(({ filename }, index) => `[${JSON.stringify(filename)}, load${index}]`);
  return `// @ts-nocheck
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
${imports.join("")}const modules = new Set(${JSON.stringify(modules.map(({ filename }) => filename))});
const loaders = new Map([${loaders.join(", ")}]);
const mains = new Map(${JSON.stringify([...mains])});

function isOnDisk(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
const isFile = (path) => modules.has(path) || isOnDisk(path);

function withExtension(path) {
  return [".js", ".json", ".node"].map((extension) => path + extension).find(isFile);
}

function mainOnDisk(path) {
  const file = resolve(path, "package.json");
  if (!isOnDisk(file)) return undefined;
  let manifest;
  try {
    manifest = parsed(file);
  } catch {}
  if (Object(manifest) === manifest && !Array.isArray(manifest)) return manifest.main;
  throw failure("Invalid package config " + file + ".", "ERR_INVALID_PACKAGE_CONFIG");
}

function inFolder(path) {
  const main = mains.get(path) ?? mainOnDisk(path);
  const index = resolve(path, "index");
  if (typeof main !== "string" || main === "") return withExtension(index);
  const named = resolve(path, main);
  const found = isFile(named) ? named : (withExtension(named) ?? withExtension(named + "/index") ?? withExtension(index));
  if (found !== undefined) return found;
  const advice = '. Please verify that the package.json has a valid "main" entry';
  throw failure("Cannot find module '" + named + "'" + advice, "MODULE_NOT_FOUND");
}

/** The file that \`id\` names in the file \`from\`. Undefined for a package, and for a relative name that leads out of the program's root. */
export function findFile(id, from) {
  if (typeof id !== "string") return undefined;
  const isRelative = /^\\.\\.?(\\/|$)/.test(id);
  if (!id.startsWith("/") && (!isRelative || from === undefined)) return undefined;
  const name = isRelative ? join(dirname(from).slice(1), id) : id;
  if (/^\\.\\.(\\/|$)/.test(name)) return undefined;
  const path = resolve("/", name);
  const isFolder = /(^|\\/)\\.{0,2}$/.test(id);
  const found = (isFolder ? undefined : isFile(path) ? path : withExtension(path)) ?? inFolder(path);
  if (found !== undefined) return isOnDisk(found) ? realpathSync(found) : found;
  throw failure("Cannot find module '" + id + "'", "MODULE_NOT_FOUND");
}

const failure = (message, code) => Object.assign(new Error(message), { code });

/** The value of the JSON file that \`id\` names, the same one each time. Undefined for any other file. */
export function loadData(id, from) {
  const path = findFile(id, from);
  if (path === undefined || extname(path) !== ".json") return undefined;
  if (!loaders.has(path)) {
    const value = parsed(path);
    loaders.set(path, () => value);
  }
  return loaders.get(path)();
}

function parsed(path) {
  const text = readFileSync(path, "utf8").replace(/^\\uFEFF/, "");
  try {
    return JSON.parse(text);
  } catch (error) {
    error.message = path + ": " + error.message;
    throw error;
  }
}
`;
};
