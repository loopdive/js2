// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The global names that Node adds to those of the language (`lib/internal/bootstrap/`), and which of them a program uses. */
import { runInNewContext } from "node:vm";

import { ts } from "../../../src/ts-api.ts";
import type { NodeLibrary } from "./lib-source.mts";
import { provides } from "./program.mts";

/** Where the value of a name comes from (`runtime/globals.js`): a module's member, or `module` itself. */
interface GlobalOrigin {
  readonly module?: string;
  readonly isWhole?: boolean;
  /** Its member is a function, and only its call loads the module. */
  readonly isLateLoaded?: boolean;
  readonly isEnumerable?: boolean;
  /** Node provides a getter with a global receiver check and no setter. */
  readonly isReadOnly?: boolean;
  /** js2 lacks it: a read fails, and the program tells of that at its end. */
  readonly isAbsent?: boolean;
}

export interface NodeGlobal {
  readonly name: string;
  readonly origin: GlobalOrigin;
  /** What the program holds for it. */
  readonly modules: readonly string[];
}

const membersOf = (module: string, names: readonly string[], isEnumerable = false): [string, GlobalOrigin][] =>
  names.map((name) => [name, { module, isEnumerable }]);

const ORIGINS: ReadonlyMap<string, GlobalOrigin> = new Map([
  ["global", { isWhole: true, isEnumerable: true }],
  ["process", { module: "process", isWhole: true }],
  ["fetch", { module: "internal/deps/undici/undici", isLateLoaded: true, isEnumerable: true }],
  ...membersOf("buffer", ["Buffer"]),
  ...membersOf("buffer", ["atob", "btoa"], true),
  ...membersOf(
    "timers",
    ["clearImmediate", "clearInterval", "clearTimeout", "setImmediate", "setInterval", "setTimeout"],
    true,
  ),
  ...membersOf("internal/process/task_queues", ["queueMicrotask"], true),
  ...membersOf("internal/worker/js_transferable", ["structuredClone"], true),
  ...membersOf("internal/url", ["URL", "URLSearchParams", "URLPattern"]),
  ...membersOf("internal/abort_controller", ["AbortController", "AbortSignal"]),
  ...membersOf("internal/event_target", ["CustomEvent", "Event", "EventTarget"]),
  ...membersOf("internal/per_context/domexception", ["DOMException"]),
  ...membersOf("internal/encoding", ["TextDecoder", "TextEncoder"]),
  ...membersOf("internal/blob", ["Blob"]),
  ...membersOf("internal/file", ["File"]),
  ["crypto", { module: "internal/crypto/webcrypto", isReadOnly: true }],
  ...membersOf("internal/crypto/webcrypto", ["Crypto", "CryptoKey", "SubtleCrypto"]),
  // The constructors exposed by internal/bootstrap/web/exposed-wildcard.js are also exports of stream/web.
  ...membersOf("stream/web", [
    "TransformStream",
    "TransformStreamDefaultController",
    "WritableStream",
    "WritableStreamDefaultController",
    "WritableStreamDefaultWriter",
    "ReadableStream",
    "ReadableStreamDefaultReader",
    "ReadableStreamBYOBReader",
    "ReadableStreamBYOBRequest",
    "ReadableByteStreamController",
    "ReadableStreamDefaultController",
    "ByteLengthQueuingStrategy",
    "CountQueuingStrategy",
    "TextEncoderStream",
    "TextDecoderStream",
    "CompressionStream",
    "DecompressionStream",
  ]),
  ...membersOf("internal/worker/io", ["BroadcastChannel", "MessageChannel", "MessagePort"]),
]);

const LANGUAGE_GLOBALS = new Set(runInNewContext("Object.getOwnPropertyNames(globalThis)") as string[]);
/** The globals Node adds to those of the language. */
export const NODE_GLOBALS: ReadonlySet<string> = new Set(
  Object.getOwnPropertyNames(globalThis).filter((name) => !LANGUAGE_GLOBALS.has(name)),
);

const GLOBAL_OBJECTS = new Set(["globalThis", "global"]);

/** Whether `node` is the `b` of `a.b` or a key, which names no variable; a member of the global object does. */
export function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node)
    return !(ts.isIdentifier(parent.expression) && GLOBAL_OBJECTS.has(parent.expression.text));
  return (ts.isObjectLiteralElement(parent) || ts.isClassElement(parent)) && parent.name === node;
}

/** The names that `text` may read of the global object. */
function namesRead(text: string): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !(isMemberName(node) && !ts.isShorthandPropertyAssignment(node.parent)))
      names.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("file.js", text, ts.ScriptTarget.Latest, true));
  return names;
}

/** Where a CommonJS program gets Node's global `name` from. */
function originOf(library: NodeLibrary, name: string): GlobalOrigin {
  const origin = ORIGINS.get(name);
  if (!origin) return { isAbsent: true };
  return !origin.module || origin.isLateLoaded || provides(library, origin.module) ? origin : { isAbsent: true };
}

/** The globals of Node that the CommonJS files `sources` name; none where `library` is not the whole of Node's. */
export function globalsOf(library: NodeLibrary, sources: readonly string[]): NodeGlobal[] {
  // Node's queue of `nextTick` comes with its timers.
  if (!provides(library, "timers")) return [];
  const read = new Set(sources.flatMap((text) => [...namesRead(text)]));
  return [...NODE_GLOBALS].flatMap((name) => {
    if (!read.has(name)) return [];
    const origin = originOf(library, name);
    const modules = origin.module && !origin.isLateLoaded ? [origin.module, "timers"] : ["timers"];
    return [{ name, origin, modules }];
  });
}
