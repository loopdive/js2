// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9859) What a global name, a module of Node or of Python or a member of `process` gives a package. What no table knows
 * is listed by its name: only what is known to lead nowhere may be left out.
 */
import { engineProperty } from "../ir/analysis/object-flow/engine-properties.js";

export const KINDS = [
  "network",
  "files",
  "storage",
  "environment",
  "programs",
  "code",
  "web page",
  "input and output",
  "globals",
  "built-ins",
  "packages",
  "other",
] as const;
export type Kind = (typeof KINDS)[number];

/** `kind: name`, as a list shows it. */
export type Reach = `${Kind}: ${string}`;

type Table = ReadonlyMap<string, Kind | undefined>;

/** `undefined` stands for what leads nowhere: it computes, or waits. */
const table = (rows: readonly (readonly [Kind | undefined, string])[]): Table =>
  new Map(rows.flatMap(([kind, names]) => names.split(" ").map((name) => [name, kind] as const)));

const GLOBALS = table([
  [
    "network",
    "fetch XMLHttpRequest WebSocket WebSocketStream WebTransport EventSource RTCPeerConnection Request navigator",
  ],
  ["files", "showOpenFilePicker showSaveFilePicker showDirectoryPicker"],
  ["storage", "localStorage sessionStorage indexedDB caches cookieStore BroadcastChannel"],
  ["programs", "Worker SharedWorker ServiceWorker importScripts"],
  ["code", "eval WebAssembly ShadowRealm"],
  ["web page", "document top parent frames opener location history customElements Image Audio Option open"],
  ["input and output", "console alert confirm prompt print"],
  [
    undefined,
    "Temporal AsyncIterator DisposableStack AsyncDisposableStack SuppressedError Float16Array " +
      "setTimeout clearTimeout setInterval clearInterval setImmediate clearImmediate queueMicrotask " +
      "requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback performance " +
      "URL URLSearchParams URLPattern TextEncoder TextDecoder atob btoa structuredClone " +
      "AbortController AbortSignal Event EventTarget CustomEvent DOMException Blob File FormData Headers Buffer " +
      "crypto Crypto CryptoKey SubtleCrypto MessageChannel MessagePort MessageEvent",
  ],
]);

/** Names of Node's modules without `node:` and without what follows a `/`. */
const MODULES = table([
  ["network", "http https http2 net tls dgram dns quic"],
  ["files", "fs sqlite"],
  ["environment", "os"],
  ["programs", "child_process cluster worker_threads"],
  ["code", "vm module inspector repl v8 wasi process"],
  ["input and output", "console readline tty"],
  [
    undefined,
    "assert async_hooks buffer constants crypto diagnostics_channel events path perf_hooks punycode querystring stream " +
      "string_decoder sys timers url util zlib",
  ],
]);

const PROCESS = table([
  ["environment", "env argv argv0 execArgv execPath cwd title pid ppid getuid geteuid getgid getegid config report"],
  ["programs", "exit abort kill reallyExit chdir setuid setgid umask"],
  ["input and output", "stdin stdout stderr emitWarning"],
  [
    undefined,
    "arch browser platform version versions release features nextTick hrtime uptime memoryUsage cpuUsage type " +
      "on once off emit addListener removeListener removeAllListeners listeners listenerCount exitCode",
  ],
]);

/** All of Python's built-in names that lead outside the code. */
const PYTHON_NAMES = table([
  ["files", "open"],
  ["programs", "exit quit"],
  ["code", "eval exec compile __import__ __builtins__ globals locals vars getattr setattr delattr breakpoint help"],
  ["input and output", "print input"],
]);

/** Python's modules, by the first part of the name. */
const PYTHON_MODULES = table([
  ["network", "socket ssl http urllib ftplib smtplib imaplib poplib telnetlib socketserver xmlrpc asyncio webbrowser"],
  ["files", "io pathlib shutil tempfile glob fileinput sqlite3 dbm shelve zipfile tarfile mmap"],
  ["environment", "os platform getpass pwd site sysconfig"],
  ["programs", "subprocess multiprocessing pty signal"],
  ["code", "sys builtins importlib imp ctypes cffi pickle marshal code codeop runpy inspect gc js pyodide"],
  [undefined, "math typing __future__"],
]);

const inTable = (names: Table, name: string, shown: string, unknown: Kind): Reach[] => {
  const kind = names.has(name) ? names.get(name) : unknown;
  return kind ? [`${kind}: ${shown}`] : [];
};

/** What code gets by a global name; nothing for the names of the language that only compute. */
export const reachOfGlobal = (name: string): Reach[] =>
  !GLOBALS.has(name) && engineProperty("", name) !== undefined ? [] : inTable(GLOBALS, name, name, "globals");

/** Globals of a web page that are words an object of the package may well have for a property. */
const WORDS = /^(top|parent|frames|opener|open|location|history|caches|alert|confirm|prompt|print)$/;

/** Whether `this.name` asks for a global where `this` can be the global object as well as one of the package. */
export const isHostName = (name: string): boolean =>
  name === "process" || (GLOBALS.get(name) !== undefined && !WORDS.test(name));

/** What code gets by `process.member`. A member that is not known may give any module of Node. */
export const reachOfProcess = (member: string): Reach[] => inTable(PROCESS, member, `process.${member}`, "code");

/** What code gets by a module of Node; undefined where Node has no such module. */
export function reachOfModule(specifier: string): Reach[] | undefined {
  const name = specifier.replace(/^node:/, "");
  const [family] = name.split("/") as [string];
  if (name === specifier && !MODULES.has(family)) return undefined;
  return inTable(MODULES, family, `node:${name}`, "other");
}

/** What Python code gets by a name that no function around it defines. Without an entry it is one of its own, or computes. */
export function reachOfPythonName(name: string): Reach[] {
  const kind = PYTHON_NAMES.get(name);
  return kind ? [`${kind}: ${name}`] : [];
}

/** What Python code gets by a module that is no file of the program. */
export const reachOfPythonModule = (module: string): Reach[] =>
  inTable(PYTHON_MODULES, module.split(".")[0]!, `module ${module}`, "other");

/** Whether the entry can stand for anything: a list that has it says nothing about what an update adds behind it. */
export const isOpenEnded = (reach: string): boolean =>
  /^(code|other): |^web page: (document|top|parent|frames|opener)$|^globals: (?!sets )/.test(reach);
