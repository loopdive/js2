// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9909) Runs packages where the page can end them: a js2 module behind a door, or JavaScript as it is. */
import { splitValueBridge } from "../../../src/runtime/value-bridge.js";
import { type Asked, importsFor } from "./door.js";

export interface RunRequest {
  /** A module, or the text of a JavaScript file. */
  readonly code: Uint8Array | string;
  readonly call: string;
  readonly args: readonly unknown[];
  readonly mayLoad: readonly string[];
}

export type RunMessage =
  | { readonly started: true }
  | { readonly asked: Asked }
  | { readonly value: unknown }
  | { readonly error: string };

const say = (message: RunMessage): void => postMessage(message);

type Exports = Readonly<Record<string, (...args: readonly unknown[]) => unknown>>;

async function startModule(binary: Uint8Array, mayLoad: readonly string[]): Promise<Exports> {
  const imports = importsFor(
    () => instance.exports as Record<string, Function>,
    mayLoad,
    (asked) => say({ asked }),
  );
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, imports);
  return { ...instance.exports, ...splitValueBridge(instance.exports, true).wrapped } as Exports;
}

const browserFetch = globalThis.fetch;

/** The package as a page runs it, beside the others. Its `fetch` is the browser's, and the page only takes note of it. */
async function startJavaScript(text: string): Promise<Exports> {
  globalThis.fetch = (address, options) => {
    say({ asked: { what: `fetch ${address}`, granted: true } });
    return browserFetch(address, options);
  };
  const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
  return import(/* @vite-ignore */ url);
}

addEventListener("message", async ({ data: { code, call, args, mayLoad } }: MessageEvent<RunRequest>) => {
  // The page counts the time from here: also a start that never ends has to be ended.
  say({ started: true });
  try {
    const exports = await (typeof code === "string" ? startJavaScript(code) : startModule(code, mayLoad));
    if (typeof exports[call] !== "function") throw new Error(`the package has no function ${call}`);
    say({ value: await exports[call](...args) });
  } catch (error) {
    say({ error: error instanceof Error ? error.message : String(error) });
  }
});
