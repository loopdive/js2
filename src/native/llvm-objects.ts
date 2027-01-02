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

export const objectHash = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");
const checksum = (key: string, bytes: Uint8Array) => createHash("sha256").update(key).update(bytes).digest();

export function readObject(store: NativeObjectStore, key: string): Uint8Array | undefined {
  const saved = store.read(key);
  if (!saved || saved.length <= 32) return undefined;
  const bytes = saved.subarray(32);
  return checksum(key, bytes).equals(saved.subarray(0, 32)) ? bytes : undefined;
}

export function writeObject(store: NativeObjectStore, key: string, bytes: Uint8Array): void {
  store.write(key, Buffer.concat([checksum(key, bytes), bytes]));
}

/** Only the private merged profile is relocatable. Match both the requested flag and
 * the effective cc1 input. Unknown driver spellings or additional inputs stay uncached. */
function objectInputs(tool: ClangTool, invocation: string) {
  const requested = tool.flags.filter((flag) => flag.startsWith("-fprofile-use="));
  const effective = invocation.match(/"-fprofile-instrument-use-path=[^"]*"/g) ?? [];
  if (!requested.length && !effective.length) return [tool, invocation];
  if (requested.length !== 1 || effective.length !== 1) return;
  const file = requested[0]!.slice("-fprofile-use=".length);
  if (effective[0] !== `"-fprofile-instrument-use-path=${file}"`) return;
  const digest = objectHash(readFileSync(file));
  const flags = tool.flags.map((flag) => (flag === requested[0] ? { profile: digest } : flag));
  return [{ ...tool, flags }, invocation.replace(effective[0], '"-fprofile-instrument-use-path=<merged>"')];
}

/** Ask the driver for the actual compiler and its effective arguments, including any default config.
 * A custom CC command may depend on other files. Leave such builds uncached. */
function identify(tool: ClangTool): string | undefined {
  const { compiler, flags } = tool;
  if (!isClangDriver(compiler)) return undefined;
  const { status, stderr } = spawnSync(compiler, [...flags, "-###", "-x", "ir", "-", "-o", "-"], { encoding: "utf8" });
  const executable = status === 0 && /^\s*"([^"]+)" "-cc1" /m.exec(stderr)?.[1];
  if (!executable) return undefined;
  // It names the working directory for the debugger, which these objects tell nothing.
  const invocation = stderr.replace(/"-f(?:debug|coverage)-compilation-dir=[^"]*"/g, "");
  const inputs = objectInputs(tool, invocation);
  if (!inputs) return;
  return createHash("sha256").update(JSON.stringify(inputs)).update(readFileSync(executable)).digest("hex");
}

/** The object alone is reusable. The current module or native runtime is always linked separately. */
export function llvmObjectStore(directory: NativeObjectStore, tool: ClangTool): LlvmObjects | undefined {
  try {
    const identity = identify(tool);
    if (!identity) return undefined;
    const key = (text: readonly string[], variant: string) =>
      text
        .reduce((hash, piece) => hash.update(piece), createHash("sha256").update(`${identity}${variant}\0`))
        .digest("hex");
    return {
      tool,
      identity,
      read: (text, variant) => readObject(directory, key(text, variant)),
      write: (text, variant, object) => writeObject(directory, key(text, variant), object),
    };
  } catch {
    // A compiler we cannot identify is still usable without the cache.
    return undefined;
  }
}
