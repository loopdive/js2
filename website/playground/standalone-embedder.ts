// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Browser embedder for `target: "standalone"` modules (#8059).
//
// A standalone module names every platform service it needs as an explicit,
// versioned capability (`result.capabilityRequirements`). This embedder
// provides exactly four of them, and nothing else:
//
//   clock@1             env::__date_now          <- deps.dateNow
//   timers@1            env::__timer_*           <- deps.setTimeout & co.
//   dom@1               the eight subtree imports <- an explicit root element
//   dom-interaction@1   addEventListener, style.background on that subtree
//
// console output needs no import: the module keeps it in an in-module sink
// that `flushStdout` reads through `__stdout_prepare`/`__stdout_char`.
// A module that needs any other import is refused before instantiation, so the
// playground can never fall back to the JS-host import set.

import type { CompileResult } from "../../src/index.js";
import { buildCompiledImports } from "../../src/runtime.js";
import type { DomCapabilityRoot } from "../../src/runtime/dom-capability-adapter.js";

export type { DomCapabilityRoot };

/** Capability ids (see src/capability-registry.ts) this embedder provides. */
const PROVIDED_CAPABILITIES: ReadonlySet<string> = new Set(["clock", "timers", "dom", "dom-interaction"]);

export interface TimerProvider {
  setTimeout(callback: () => void, ms?: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(callback: () => void, ms?: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface EmbedderCapabilities {
  /** dom@1 subtree root; required when the module selects the dom capability. */
  readonly dom?: DomCapabilityRoot;
  /** clock@1 provider, epoch milliseconds. */
  readonly dateNow?: () => number;
  /** timers@1 provider. */
  readonly timers?: TimerProvider;
  /** Receives each line the module printed through `console.*`. */
  readonly onStdout?: (line: string) => void;
}

export interface StandaloneInstance {
  readonly instance: WebAssembly.Instance;
  readonly exports: Record<string, unknown>;
  /** Forward the complete lines printed since the last flush to `onStdout`. */
  flushStdout(): void;
  /** Render a value thrown out of the module, including a native Wasm exception payload. */
  describeError(error: unknown): string;
}

/** Imports of `result` that no capability provided by this embedder owns. */
export function unsupportedImports(result: CompileResult): string[] {
  const owned = new Set<string>();
  for (const requirement of result.capabilityRequirements ?? []) {
    if (!PROVIDED_CAPABILITIES.has(requirement.id) || !requirement.selectedProviders.includes("embedder")) continue;
    for (const entry of requirement.imports) owned.add(`${entry.module}::${entry.name}`);
  }
  return result.imports.map(({ module, name }) => `${module}::${name}`).filter((key) => !owned.has(key));
}

function requiredCapabilityIds(result: CompileResult): Set<string> {
  return new Set(
    (result.capabilityRequirements ?? [])
      .filter(({ selectedProviders }) => selectedProviders.includes("embedder"))
      .map(({ id }) => id),
  );
}

/**
 * The capability dependencies the module asks for. The compiled adapter refuses
 * a dependency without a matching requirement, so only required ones are passed.
 */
function capabilityDeps(
  required: ReadonlySet<string>,
  caps: EmbedderCapabilities,
): Record<string, unknown> | undefined {
  const deps: Record<string, unknown> = {};
  if (required.has("clock")) {
    if (!caps.dateNow) throw new Error("This program reads the clock; the embedder has no clock@1 provider.");
    deps.dateNow = caps.dateNow;
  }
  if (required.has("timers")) {
    if (!caps.timers) throw new Error("This program uses timers; the embedder has no timers@1 provider.");
    // Called unbound: browsers reject a timer function invoked on another receiver.
    const { setTimeout, clearTimeout, setInterval, clearInterval } = caps.timers;
    Object.assign(deps, {
      setTimeout: (callback: () => void, ms?: number) => setTimeout(callback, ms),
      clearTimeout: (handle: unknown) => clearTimeout(handle),
      setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: unknown) => clearInterval(handle),
    });
  }
  return Object.keys(deps).length > 0 ? deps : undefined;
}

function readNativeString(length: number, charAt: (index: number) => number, from = 0): string {
  let text = "";
  for (let index = from; index < length; index++) text += String.fromCharCode(charAt(index));
  return text;
}

/** Instantiate a standalone module against the explicit browser capabilities. */
export async function instantiateStandalone(
  result: CompileResult,
  caps: EmbedderCapabilities = {},
  /** The bytes to run, when they differ from `result.binary` (e.g. after wasm-opt). */
  binary: Uint8Array = result.binary,
): Promise<StandaloneInstance> {
  const missing = unsupportedImports(result);
  if (missing.length > 0) {
    throw new Error(`This program needs imports the standalone embedder does not provide: ${missing.join(", ")}`);
  }
  const required = requiredCapabilityIds(result);
  if (required.has("dom") && !caps.dom) {
    throw new Error("This program uses the DOM; the embedder has no dom@1 root.");
  }
  const imports = buildCompiledImports(
    result,
    capabilityDeps(required, caps),
    required.has("dom") ? { domRoot: caps.dom as unknown as Element } : {},
  );
  // The adapter result also carries lifecycle hooks (setInstance); only its
  // namespace objects are Wasm imports.
  const namespaces = Object.fromEntries(
    Object.entries(imports).filter(([, value]) => typeof value === "object" && value !== null),
  ) as WebAssembly.Imports;
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, namespaces);
  imports.setInstance?.(instance);
  const exports = instance.exports as Record<string, unknown>;

  const prepareStdout = exports.__stdout_prepare as (() => number) | undefined;
  const stdoutChar = exports.__stdout_char as ((index: number) => number) | undefined;
  let consumed = 0;
  let pending = "";
  const flushStdout = (): void => {
    if (!prepareStdout || !stdoutChar || !caps.onStdout) return;
    const length = prepareStdout();
    if (length <= consumed) return;
    const lines = (pending + readNativeString(length, stdoutChar, consumed)).split("\n");
    consumed = length;
    pending = lines.pop()!;
    for (const line of lines) caps.onStdout(line);
  };

  const describeError = (error: unknown): string => {
    const tag = exports.__exn_tag as WebAssembly.Tag | undefined;
    const prepare = exports.__exn_render_prepare as ((payload: unknown) => number) | undefined;
    const charAt = exports.__exn_render_char as ((index: number) => number) | undefined;
    if (error instanceof WebAssembly.Exception && tag && prepare && charAt && error.is(tag)) {
      return readNativeString(prepare(error.getArg(tag, 0)), charAt);
    }
    if (error instanceof Error) return error.stack ?? error.message;
    return String(error);
  };

  return { instance, exports, flushStdout, describeError };
}

/** dom@1 root backed by a real element: the program sees `el` as `document.body`. */
export function browserDomRoot(el: HTMLElement): DomCapabilityRoot {
  const doc = el.ownerDocument;
  return {
    body: el,
    contains: (candidate) => candidate instanceof Node && el.contains(candidate),
    createElement: (tagName) => doc.createElement(tagName),
  };
}
