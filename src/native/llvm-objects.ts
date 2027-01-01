// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type ClangTool, type LlvmObjects, isClangDriver } from "./clang.js";

/** One store per version of the compiler that produces LLVM. */
export interface NativeObjectStore {
  read(question: string): Uint8Array | undefined;
  write(question: string, answer: Uint8Array): void;
}

const digest = (key: string, data: Uint8Array) => createHash("sha256").update(key).update(data).digest();

/** Ask the driver for the actual compiler and its effective arguments, including any default config.
 * A custom CC command may depend on other files. Leave such builds uncached. */
function identify(tool: ClangTool): string | undefined {
  const { compiler, flags } = tool;
  if (!isClangDriver(compiler)) return undefined;
  const { status, stderr } = spawnSync(compiler, [...flags, "-###", "-x", "ir", "-", "-o", "-"], { encoding: "utf8" });
  if (status !== 0) return undefined;
  const executable = /^\s*"([^"]+)" "-cc1" /m.exec(stderr)?.[1];
  if (!executable) return undefined;
  // It names the working directory for the debugger, which these objects tell nothing.
  const invocation = stderr.replace(/"-f(?:debug|coverage)-compilation-dir=[^"]*"/g, "");
  return createHash("sha256")
    .update(JSON.stringify([tool, invocation]))
    .update(readFileSync(executable))
    .digest("hex");
}

/** The object alone is reusable. The current module or native runtime is always linked separately. */
export function llvmObjectStore(directory: NativeObjectStore, tool: ClangTool): LlvmObjects | undefined {
  try {
    const identity = identify(tool);
    if (!identity) return undefined;
    const key = (text: string, variant: string) =>
      createHash("sha256").update(identity).update(variant).update("\0").update(text).digest("hex");
    return {
      tool,
      identity,
      read(text, variant) {
        const id = key(text, variant);
        const kept = directory.read(id);
        if (!kept) return undefined;
        const object = kept.subarray(32);
        return digest(id, object).equals(kept.subarray(0, 32)) ? object : undefined;
      },
      write(text, variant, object) {
        const id = key(text, variant);
        directory.write(id, Buffer.concat([digest(id, object), object]));
      },
    };
  } catch {
    // A compiler we cannot identify is still usable without the cache.
    return undefined;
  }
}
