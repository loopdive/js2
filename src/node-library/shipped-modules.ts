// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Node's modules that a program can import, by the names their import has without `node:`. */
export const SHIPPED_MODULES: ReadonlySet<string> = new Set([
  "assert",
  "assert/strict",
  "async_hooks",
  "buffer",
  "constants",
  "diagnostics_channel",
  "events",
  "fs",
  "fs/promises",
  "http",
  "net",
  "os",
  "path",
  "path/posix",
  "path/win32",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "readline/promises",
  "stream",
  "stream/promises",
  "string_decoder",
  "sys",
  "test",
  "timers",
  "timers/promises",
  "url",
  "util",
  "util/types",
]);

/** Those that only a program with a system can import: in any other, what it writes would be gone with the program. */
const SYSTEM_MODULES: ReadonlySet<string> = new Set(["fs", "fs/promises", "http", "net", "test"]);

/** Those that Node knows only by their name with `node:`. */
const WITH_SCHEME: ReadonlySet<string> = new Set(["test"]);

/** The module that `specifier` names, or undefined when the compiler has none of Node's for such a program. */
export function shippedModule(specifier: string, hasSystem: boolean): string | undefined {
  const id = specifier.replace(/^node:/, "");
  if (id === specifier && WITH_SCHEME.has(id)) return undefined;
  return SHIPPED_MODULES.has(id) && (hasSystem || !SYSTEM_MODULES.has(id)) ? id : undefined;
}

/** Names in the graph that no file system path has. */
export const LIBRARY_FILE = "<node-library>.js";
export const moduleFile = (id: string): string => `<node-module ${id.replaceAll("/", "-")}>.js`;

/** Whether the compiler added the file `name` to the program for its imports of Node's modules. */
export const isNodeLibraryFile = (name: string): boolean => /^<node-(library|module [\w-]+)>\.js$/.test(name);

const MODULE_NAME = /["'](?:node:)?([\w/]+)["']/g;

/** Whether a text of `files` may read a global that only Node has. */
export const mayReadGlobal = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => /\b(Buffer|process)\b/.test(text));

/** Whether a text of `files` may import one, for a program that then loads their texts. */
export const mayImportNodeModule = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => [...text.matchAll(MODULE_NAME)].some(([, name]) => SHIPPED_MODULES.has(name!)));
