// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#11065) A `require` of a name that the program computes. A program that has files when it runs looks for the name as
// Node does, and loads a JSON file, which needs no compiler. Any other answer would need one: the program ends by name.

import { LOADER_EXPORT } from "./shared/contracts/cjs-loader-abi.js";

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

/** The module with the lookups. The program's own `modules` are no files when it runs. */
export const runTimeFiles = (modules: readonly ProgramModule[]): string => {
  const data = modules.filter(({ isData }) => isData);
  const imports = data.map(
    ({ specifier }, index) => `import { ${LOADER_EXPORT} as load${index} } from ${JSON.stringify(specifier)};\n`,
  );
  const loaders = data.map(({ filename }, index) => `[${JSON.stringify(filename)}, load${index}]`);
  return `// @ts-nocheck
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
${imports.join("")}const modules = new Set(${JSON.stringify(modules.map(({ filename }) => filename))});
const loaders = new Map([${loaders.join(", ")}]);

const isOnDisk = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
const isFile = (path) => modules.has(path) || isOnDisk(path);

function withExtension(path) {
  return [".js", ".json", ".node"].map((extension) => path + extension).find(isFile);
}

function inFolder(path) {
  const manifest = path + "/package.json";
  const main = isOnDisk(manifest) ? JSON.parse(readFileSync(manifest, "utf8")).main : undefined;
  const index = path + "/index";
  if (typeof main !== "string" || main === "") return withExtension(index);
  const named = resolve(path, main);
  return isFile(named) ? named : (withExtension(named) ?? withExtension(named + "/index") ?? withExtension(index));
}

/** The file that \`id\` names in the file \`from\`. Undefined for a package, and for a relative name in no known file. */
export function findFile(id, from) {
  if (typeof id !== "string") return undefined;
  const isRelative = /^\\.\\.?(\\/|$)/.test(id);
  if (!id.startsWith("/") && (!isRelative || from === undefined)) return undefined;
  const path = isRelative ? resolve(dirname(from), id) : resolve(id);
  const isFolder = /(^|\\/)\\.{0,2}$/.test(id);
  const found = (isFolder ? undefined : isFile(path) ? path : withExtension(path)) ?? inFolder(path);
  if (found !== undefined) return isOnDisk(found) ? realpathSync(found) : found;
  const error = new Error("Cannot find module '" + id + "'");
  error.code = "MODULE_NOT_FOUND";
  throw error;
}

/** The value of the JSON file that \`id\` names, the same one each time. Undefined for any other file. */
export function loadData(id, from) {
  const path = findFile(id, from);
  if (path === undefined || !path.endsWith(".json")) return undefined;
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
