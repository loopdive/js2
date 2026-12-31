// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Node's modules that a program can import, by the names their import has without `node:`. */
export const SHIPPED_MODULES: ReadonlySet<string> = new Set([
  "assert",
  "assert/strict",
  "async_hooks",
  "buffer",
  "child_process",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "dns/promises",
  "events",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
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
  "tls",
  "tty",
  "url",
  "util",
  "util/types",
  "v8",
  "vm",
  "worker_threads",
  "zlib",
]);

/** Those that only a program with a system can import: in any other, what it writes would be gone with the program. */
const SYSTEM_MODULES: ReadonlySet<string> = new Set([
  "child_process",
  "dgram",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "net",
  "test",
  "tls",
]);

/** Those that Node knows only by their name with `node:`. */
const WITH_SCHEME: ReadonlySet<string> = new Set(["test"]);

/** The module that `specifier` names, or undefined when the compiler has none of Node's for such a program. */
export function shippedModule(specifier: string, hasSystem: boolean): string | undefined {
  const id = specifier.replace(/^node:/, "");
  if (id === specifier && WITH_SCHEME.has(id)) return undefined;
  return SHIPPED_MODULES.has(id) && (hasSystem || !SYSTEM_MODULES.has(id)) ? id : undefined;
}

const MODULE_NAME = /["'](?:node:)?([\w/]+)["']/g;

/** Whether a text of `files` may read a global that only Node has. */
export const mayReadGlobal = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => /\b(Buffer|process)\b/.test(text));

/** Whether a text of `files` may import one, for a program that then loads their texts. */
export const mayImportNodeModule = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => [...text.matchAll(MODULE_NAME)].some(([, name]) => SHIPPED_MODULES.has(name!)));
