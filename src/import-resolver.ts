// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Recognized Node.js builtin module specifiers (#1044). */
export const NODE_BUILTIN_MODULES = new Set([
  "http",
  "https",
  "http2",
  "url",
  "querystring",
  "stream",
  "stream/web",
  "events",
  "buffer",
  "zlib",
  "util",
  // (#4616) `import {isNativeError} from 'node:util/types'` — jest-util's
  // isError delegates to it (Error.isError is absent on Node 22). Same
  // subpath-module pattern as stream/web and fs/promises; the runtime adapter
  // require()s the specifier verbatim.
  "util/types",
  "path",
  "process",
  "net",
  "tls",
  "fs",
  "crypto",
  "os",
  "module",
  "fs/promises",
  "child_process",
  "assert",
  "dns",
  "dgram",
  "cluster",
  "readline",
  "string_decoder",
  "timers",
  "tty",
  "vm",
  "worker_threads",
  "perf_hooks",
  "async_hooks",
  "diagnostics_channel",
  "console",
]);

/**
 * #1492 — Typed stubs for known Node.js builtin functions that are exposed
 * as named imports. The MVP covers `crypto.randomBytes` and `crypto.randomUUID`
 * (the most-requested standalone-host-bridge functions for backend code).
 *
 * When the user writes `import { randomBytes } from "node:crypto"` and calls
 * `randomBytes(n)`, `preprocessImports` substitutes a declare-function host
 * import named `__nodefn__crypto__randomBytes` (typed `(number) => Uint8Array`)
 * plus a thin TS wrapper `function randomBytes(n) { return
 * __nodefn__crypto__randomBytes(n); }`. The codegen registers the host import
 * via the standard declare-function path; `compiler/import-manifest.ts` then
 * classifies the `__nodefn__*` prefix into the `node_builtin_fn` ImportIntent
 * so `runtime.ts:resolveImport` can bind it at runtime.
 *
 * Adding a new module/function: extend this table.
 */
/**
 * (#1794) Named node-builtin CLASS imports (`import { EventEmitter } from
 * "node:events"`). The generic fallback bound the local name to `declare
 * const X: any` (a null externref — every method call silently no-opped).
 * Instead, substitute the established #1044 extern-class shape:
 *
 *   declare namespace events { class EventEmitter { …typed members… } }
 *   declare const EventEmitter: typeof events.EventEmitter;
 *
 * `collectExternClass` registers the class with `namespacePath: ["events"]`,
 * so construction lowers to the `events_EventEmitter_new` host import whose
 * ImportIntent carries the namespace path — `runtime.ts`
 * `_resolveNamespacedClass` resolves it via `deps.events` ??
 * `require("events")`. Instance methods ride the extern-method imports;
 * listener closures cross via the #1382 callback bridge, and the
 * listener-registering methods are on the #1695 deferred-callback allowlist
 * (persistent capture writebacks) — see closures/callback-classification.ts.
 * The `typeof` const makes the BARE name resolve to the same class symbol,
 * so `new EventEmitter()` and `new events.EventEmitter()` are one path.
 *
 * Adding a new module/class: extend this table (members are the declare-class
 * body). Keep members typed — the extern collector maps them to Wasm sigs.
 */
const NODE_BUILTIN_CLASS_TYPED_STUBS: Record<string, Record<string, string>> = {
  events: {
    EventEmitter: [
      "constructor();",
      "on(event: string, listener: any): any;",
      "once(event: string, listener: any): any;",
      "off(event: string, listener: any): any;",
      "addListener(event: string, listener: any): any;",
      "removeListener(event: string, listener: any): any;",
      "removeAllListeners(event?: string): any;",
      "prependListener(event: string, listener: any): any;",
      "prependOnceListener(event: string, listener: any): any;",
      "emit(event: string, a0?: any, a1?: any, a2?: any): boolean;",
      "listenerCount(event: string): number;",
      "listeners(event: string): any;",
      "eventNames(): any;",
      "setMaxListeners(n: number): any;",
    ].join("\n    "),
  },
  // (#1792) node:url — the WHATWG `URL` / `URLSearchParams` classes as named
  // imports (`import { URL } from "node:url"`). The global form `new URL(...)`
  // is served by the registerBuiltinExternClasses global registration; this
  // stub gives the IMPORT form the same #1794 extern-class shape with
  // namespacePath ["url"] so runtime `_resolveNamespacedClass` binds it to
  // `deps.url ?? require("url")` — functionally the same host constructor as
  // the global (`require("url").URL === globalThis.URL` in Node).
  url: {
    URL: [
      "constructor(url: any, base?: any);",
      "readonly href: string;",
      "readonly origin: string;",
      "readonly protocol: string;",
      "readonly username: string;",
      "readonly password: string;",
      "readonly host: string;",
      "readonly hostname: string;",
      "readonly port: string;",
      "readonly pathname: string;",
      "readonly search: string;",
      "readonly searchParams: any;",
      "readonly hash: string;",
      "toString(): string;",
      "toJSON(): string;",
    ].join("\n    "),
    URLSearchParams: [
      "constructor(init?: any);",
      "readonly size: number;",
      "append(name: string, value: string): any;",
      "delete(name: string, value?: string): any;",
      "get(name: string): any;",
      "getAll(name: string): any;",
      "has(name: string, value?: string): boolean;",
      "set(name: string, value: string): any;",
      "sort(): any;",
      "toString(): string;",
      "forEach(cb: any): any;",
      "entries(): any;",
      "keys(): any;",
      "values(): any;",
    ].join("\n    "),
  },
};

/** (#1794) Lookup: is `name` a known node-builtin class export of `moduleName`? */
export function nodeBuiltinClassStub(moduleName: string, name: string): string | null {
  const members = NODE_BUILTIN_CLASS_TYPED_STUBS[moduleName]?.[name];
  if (!members) return null;
  return (
    `declare namespace ${moduleName} {\n  class ${name} {\n    ${members}\n  }\n}\n` +
    `declare const ${name}: typeof ${moduleName}.${name};`
  );
}

/** Returns true if `spec` is a recognized Node.js builtin (with or without `node:` prefix). */
export function isNodeBuiltin(spec: string): boolean {
  return NODE_BUILTIN_MODULES.has(spec.replace(/^node:/, ""));
}

/** Normalizes a module specifier by stripping the `node:` prefix if present. */
export function normalizeNodeBuiltin(spec: string): string {
  return spec.replace(/^node:/, "");
}
