// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

export interface LibraryUses {
  /** Its programs may use all embedder services or just random bits. */
  readonly asksHost?: boolean | "random";
  /** Its programs can be for linear memory. */
  readonly besideLinear?: boolean;
  /** Its programs are WASI commands. */
  readonly isForCommands?: boolean;
  /** The names of the libraries of js2 whose code its text has. */
  readonly holds?: readonly string[];
}

/**
 * The compiled library of `source`, a script or (`mjs`) a module: in a process of its own, because the whole runtime
 * needs more memory than a test worker has.
 */
export async function storedLibrary(
  source: string,
  extension: "js" | "mjs" = "js",
  uses: LibraryUses = {},
): Promise<Uint8Array> {
  const directory = mkdtempSync(join(tmpdir(), "js2-library-"));
  try {
    const [input, output] = [join(directory, `library.${extension}`), join(directory, "library.wasm")];
    writeFileSync(input, source);
    const script = join(import.meta.dirname, "compile-library.ts");
    const node = ["--max-old-space-size=6144", "--stack-size=4000", "--import", "tsx"];
    await promisify(execFile)(process.execPath, [...node, script, input, output, JSON.stringify(uses)]);
    return new Uint8Array(readFileSync(output));
  } finally {
    rmSync(directory, { recursive: true });
  }
}
