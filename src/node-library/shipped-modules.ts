// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PrivateFiles } from "./private-files.js";
import type { CompiledLibrary } from "../compiler/program-library.js";
import type { ts } from "../ts-api.js";
import type { ProvidedModule } from "./provided-modules.js";

/** A standalone graph can explicitly accept storage that lasts only for the life of its instance. */
const FILE_MODULES: ReadonlySet<string> = new Set(["fs", "fs/promises"]);
/** Modules that need the command process even without an explicit process import. */
export const COMMAND_PROCESS_USERS = ["child_process", "cluster", "domain", "test"] as const;
const SYSTEM_MODULES: ReadonlySet<string> = new Set([
  ...FILE_MODULES,
  ...COMMAND_PROCESS_USERS,
  "dgram",
  "http",
  "http2",
  "https",
  "net",
  "tls",
]);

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
  ...FILE_MODULES,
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
  "stream/consumers",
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
  "zlib",
  // Behind the others, which limits reordering in the generated sources.
  "cluster",
  "domain",
  "module",
  "vm",
]);

/**
 * System modules that a program for Node cannot load without a system. Packages import the others for paths that they may
 * never take; `net` and what rests on it then connect the sockets of the program with each other.
 */
const NEEDS_COMMAND: ReadonlySet<string> = new Set([...FILE_MODULES, "cluster", "domain", "test"]);

/** The module that `specifier` names, or undefined when the compiler has none of Node's for such a program. */
export function shippedModule(
  specifier: string,
  hasSystem: boolean,
  privateFs: NodeImportOptions["privateFs"] = false,
  forNode = false,
): string | undefined {
  const id = specifier.replace(/^node:/, "");
  // Node knows it only as `node:test`.
  if (specifier === "test") return undefined;
  if (forNode && SYSTEM_MODULES.has(id) && !NEEDS_COMMAND.has(id)) return id;
  if (privateFs && FILE_MODULES.has(id)) return id;
  return SHIPPED_MODULES.has(id) && (hasSystem || !SYSTEM_MODULES.has(id)) ? id : undefined;
}

export const importsVm = (specifier: string): boolean => specifier === "vm" || specifier === "node:vm";

const MODULE_NAME = /["'](?:node:)?([\w/]+)["']/g;

/** The environment of the program that imports. */
export interface NodeImportOptions {
  /** A filename Worker snapshots its parent's process at construction. */
  readonly forWorkerFiles?: boolean;
  /** Admit the shipped, instance-local filesystem for an explicitly isolated standalone graph. */
  readonly privateFs?: PrivateFiles;
  /** A request that cannot be represented, with the original importer's source location. */
  readonly unsupported?: (what: string, at: ts.Node) => void;
  /** Whether the program is made for Node, so that it has Node's globals as a command has. */
  readonly isForNode?: boolean;
  /**
   * For a WASI command: what its environment has of the module by itself, or undefined for a module it has not. Node's own
   * module stands where the program takes more.
   */
  readonly provided?: (specifier: string) => ProvidedModule | undefined;
  /**
   * (#10012) The compiled library with all modules for the command, if there is one. Asked where the command takes more
   * than its environment has: then it takes all of them from there.
   */
  readonly compiledLibrary?: () => CompiledLibrary | undefined;
}

/** Whether a program has the globals of Node that no other environment has. */
export const hasNodeGlobals = ({ provided, isForNode }: NodeImportOptions): boolean =>
  provided !== undefined || isForNode === true;

/** Whether a text of `files` may read a global that only Node has. */
export const mayReadGlobal = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) =>
    /\b(Buffer|process|global|URLPattern|createObjectURL|revokeObjectURL)\b/.test(text),
  );

/** Whether a text of `files` may import one, for a program that then loads their texts. */
export const mayImportNodeModule = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => [...text.matchAll(MODULE_NAME)].some(([, name]) => SHIPPED_MODULES.has(name!)));
