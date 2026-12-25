// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ProgramFiles } from "./module-files.js";

/** Node's modules that a program can import, by the names their import has without `node:`. */
export const SHIPPED_MODULES: ReadonlySet<string> = new Set(["path", "path/posix", "path/win32", "process", "util"]);

/** The module that `specifier` names, or undefined when the compiler has none of Node's for it. */
export function shippedModule(specifier: string): string | undefined {
  const id = specifier.replace(/^node:/, "");
  return SHIPPED_MODULES.has(id) ? id : undefined;
}

/** Names in the graph that no file system path has. */
export const LIBRARY_FILE = "<node-library>.js";
export const moduleFile = (id: string): string => `<node-module ${id.replaceAll("/", "-")}>.js`;

/** Whether the compiler added the file `name` to the program for its imports of Node's modules. */
export const isNodeLibraryFile = (name: string): boolean => /^<node-(library|module [\w-]+)>\.js$/.test(name);

const MODULE_NAME = /["'](?:node:)?([\w/]+)["']/g;

/** Whether a text of `files` may import one, for a program that then loads their texts. */
export const mayImportNodeModule = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => [...text.matchAll(MODULE_NAME)].some(([, name]) => SHIPPED_MODULES.has(name!)));

/** `program` with the modules of Node that it imports. Their texts load only for a program that may import one. */
export async function withNodeModules<Program extends ProgramFiles>(program: Program): Promise<Program> {
  if (!mayImportNodeModule(program.files)) return program;
  const { joinNodeModules } = await import("./module-files.js");
  return { ...program, ...joinNodeModules(program) };
}
