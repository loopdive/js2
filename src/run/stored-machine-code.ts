// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9677) Keeps the machine code that V8 made of a program while it ran, so that its next run starts with it. V8 refuses
 * code of another version of itself, of other flags or for another processor; the program then runs as without it. It does
 * not notice damaged code and crashes in it, so a checksum stands before what is stored.
 */
import { createHash } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { executableKey, privateFolder } from "./private-folder.js";
import type { ProgramCache } from "./program-cache.js";
import type { LoadedProgram } from "./run-program.js";

/** `machine-code.cc`, which reaches the part of V8 that Node has no function for. */
export interface MachineCode {
  /** The functions of `module` that V8 has optimized until now; empty: none. */
  serialize(module: WebAssembly.Module): Uint8Array;
  /** The next `WebAssembly.compileStreaming` of this process answers `binary` with this code. */
  offer(binary: Uint8Array, code: Uint8Array): void;
}

/** The compiled `machine-code.cc`. A process can load it only from a file, which stays in `folder` for the next one. */
export function loadMachineCode(addon: Uint8Array, folder: string): MachineCode {
  const file = join(privateFolder(folder), `${executableKey("addon")}.node`);
  if (!existsSync(file)) {
    const unfinished = `${file}.${process.pid}`;
    writeFileSync(unfinished, addon);
    renameSync(unfinished, file);
  }
  const loaded = { exports: {} };
  process.dlopen(loaded, file);
  return loaded.exports as MachineCode;
}

const checksum = (bytes: Uint8Array): Buffer => createHash("sha256").update(bytes).digest();
const CHECKSUM_LENGTH = 32;

const keyOf = (binary: Uint8Array): string => executableKey("machine code", checksum(binary).toString("hex"));

/** Undefined for a damaged file. */
function undamaged(stored: Buffer): Buffer | undefined {
  const code = stored.subarray(CHECKSUM_LENGTH);
  return checksum(code).equals(stored.subarray(0, CHECKSUM_LENGTH)) ? code : undefined;
}

export function withStoredMachineCode(
  { serialize, offer }: MachineCode,
  cache: ProgramCache,
): (binary: Uint8Array) => Promise<LoadedProgram> {
  return async (binary) => {
    const key = keyOf(binary);
    const stored = cache.read(key);
    const code = stored && undamaged(stored);
    if (!code) {
      const module = new WebAssembly.Module(binary as BufferSource);
      // Later runs would add little: a function is optimized after it was called often, and the first run knows those.
      const finished = () => {
        const made = serialize(module);
        if (made.length > 0) cache.write(key, Buffer.concat([checksum(made), made]));
      };
      return { module, finished };
    }
    offer(binary, code);
    // Where the bytes would come from. They are here already, and V8 asks the addon for them.
    const nowhere = undefined as unknown as Response;
    return { module: await WebAssembly.compileStreaming(nowhere) };
  };
}
