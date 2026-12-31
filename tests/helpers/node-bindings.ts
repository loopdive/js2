// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's bindings for Node's modules in the Node that runs the tests: a program without Node's own files, whose event
 * loop goes on only where a test says so (`settle`).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import buffer from "node:buffer";
import { randomInt } from "node:crypto";
import fs from "node:fs";
import { posix } from "node:path";

import { NodeLibrary } from "../../scripts/node-lib/lib-source.mts";

const texts = new NodeLibrary("/none");

export class UVException extends Error {
  constructor(readonly context: { errno: number; syscall: string; path?: string; dest?: string }) {
    super(context.syscall);
  }
}

export function nodeBindings() {
  const completions: (() => void)[] = [];
  const completer =
    (inFrame = AsyncLocalStorage.snapshot()) =>
    (completion: () => void) =>
      completions.push(() => inFrame(completion));
  const activeHandles = new Set<unknown>();
  const loaded: Record<string, any> = {
    constants: { fs: fs.constants },
    timers: {
      completer: () => completer(),
      complete: (completion: () => void) => completer()(completion),
      completeForSystem: completer(),
      getLibuvNow: () => Date.now(),
      setHandleActive: (handle: unknown, isActive: boolean) =>
        isActive ? activeHandles.add(handle) : activeHandles.delete(handle),
    },
  };
  const modules: Record<string, unknown> = {
    buffer,
    path: posix,
    "internal/errors": { UVException },
    "internal/util": { normalizeEncoding: (name: string) => name?.toLowerCase() ?? "utf8" },
    "internal/validators": { validateInteger() {} },
  };
  const absent = (object: Record<string, unknown>, names: string[]) => {
    for (const name of names)
      object[name] = () => {
        throw new Error(`absent ${name}`);
      };
  };
  /** Those that a program holds only where it needs them. */
  const loadedBindings: Record<string, { exports: unknown }> = {};
  const hasBinding = (name: string): boolean => texts.runtime(`bindings/${name}`) !== undefined;
  const library = { fileMask: 0o22, process: { cwd: () => "/" }, internalBinding, hasBinding, loadedBindings };
  const requireBuiltin = Object.assign((id: string) => modules[id], { library });
  function internalBinding(name: string): any {
    if (name in loaded) return loaded[name];
    const module = { exports: {} };
    const source = texts.runtime(`bindings/${name}`)!;
    new Function("module", "absent", "absentValues", "requireBuiltin", "__js2b_random_bits", source)(
      module,
      absent,
      () => {},
      requireBuiltin,
      () => randomInt(2 ** 32),
    );
    return (loaded[name] = module.exports);
  }
  /** Runs what waits for its turn, and what comes of that. */
  function settle(): void {
    while (completions.length > 0) completions.shift()!();
  }
  return { internalBinding, settle, activeHandles, library };
}
