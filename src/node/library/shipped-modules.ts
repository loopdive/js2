// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { CONSOLE_OBJECT } from "../../shared/contracts/console-output.js";
import type { PrivateFiles } from "./private-files.js";
import type { CompiledLibrary } from "../../compiler/program-library.js";
import type { ts } from "../../ts-api.js";
import type { ProvidedModule } from "./provided-modules.js";
import { PERFORMANCE_CLASSES } from "../../shared/contracts/performance-names.js";
import { WEB_STREAM_CLASSES } from "../../shared/contracts/web-stream-names.js";

/** A standalone graph can explicitly accept storage that lasts only for the life of its instance. */
const FILE_MODULES: ReadonlySet<string> = new Set(["fs", "fs/promises"]);
/** Modules that need the command process even without an explicit process import. */
export const COMMAND_PROCESS_USERS = ["child_process", "cluster", "domain", "test"] as const;
/** Deprecated names of the parts of others, which older packages still load (#10768). */
const partsOf = (module: string, ...names: string[]): string[] => names.map((name) => `_${module}_${name}`);
const STREAM_PARTS = partsOf("stream", "duplex", "passthrough", "readable", "transform", "writable");
const HTTP_PARTS = partsOf("http", "agent", "client", "common", "incoming", "outgoing", "server");
const TLS_PARTS = [...partsOf("tls", "common", "wrap"), "_stream_wrap"];
const SYSTEM_MODULES: ReadonlySet<string> = new Set([
  ...FILE_MODULES,
  ...COMMAND_PROCESS_USERS,
  "dgram",
  "http",
  "http2",
  "https",
  "net",
  "tls",
  ...HTTP_PARTS,
  ...TLS_PARTS,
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
  "console",
  "stream/web",
  "test/reporters",
  ...STREAM_PARTS,
  ...HTTP_PARTS,
  ...TLS_PARTS,
]);

/** Those that Node knows only by their name with `node:`. */
const WITH_SCHEME: ReadonlySet<string> = new Set(["test", "test/reporters"]);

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
  if (id === specifier && WITH_SCHEME.has(id)) return undefined;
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

/** What js2's own `performance` has (`src/stdlib/timers/performance.ts`). */
const OWN_PERFORMANCE = ["now", "timeOrigin"];

/** Whether a program has the globals of Node that no other environment has. */
export const hasNodeGlobals = ({ provided, isForNode }: NodeImportOptions): boolean =>
  provided !== undefined || isForNode === true;

const LACKING_CLASSES = [...WEB_STREAM_CLASSES.lacking, ...PERFORMANCE_CLASSES];
/** `name` other than for a member that js2's own has. */
const beyondOwn = (name: string, own: Iterable<string>): string => `${name}(?!\\s*\\.\\s*(?:${[...own].join("|")})\\b)`;
/** A global that only Node has in full. */
const GLOBAL_OF_NODE = new RegExp(
  `\\b(?:Buffer|process|global|URLPattern|createObjectURL|revokeObjectURL|${LACKING_CLASSES.join("|")}|${beyondOwn("console", CONSOLE_OBJECT.identityOnly)}|${beyondOwn("performance", OWN_PERFORMANCE)})\\b`,
);

/** Whether a text of `files` may read a global that only Node has. */
export const mayReadGlobal = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => GLOBAL_OF_NODE.test(text));

/** Whether a text of `files` may import one, for a program that then loads their texts. */
export const mayImportNodeModule = (files: Readonly<Record<string, string>>): boolean =>
  Object.values(files).some((text) => [...text.matchAll(MODULE_NAME)].some(([, name]) => SHIPPED_MODULES.has(name!)));
