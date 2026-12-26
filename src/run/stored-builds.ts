// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9649) Keeps what was compiled, under a key made from the texts of all files of the program, so that a program that
 * did not change is not compiled again.
 */
import { deserialize, serialize } from "node:v8";
import { executableKey } from "./private-folder.js";
import type { ProgramCache } from "./program-cache.js";
import { readProgramFiles } from "./program-files.js";
import type { Build, BuildRequest } from "./run-program.js";

const keyOf = ({ file, module, prefer }: BuildRequest): string =>
  executableKey("program", module, prefer ?? null, readProgramFiles(file));

/** Undefined for a damaged file. */
function decoded(stored: Buffer): Build | undefined {
  try {
    return deserialize(stored) as Build;
  } catch {
    return undefined;
  }
}

/** `build`, asked only for programs that are not stored yet. */
export function withStoredBuilds<Request extends BuildRequest>(
  build: (request: Request) => Promise<Build>,
  cache: ProgramCache,
): (request: Request) => Promise<Build> {
  return async (request) => {
    const key = keyOf(request);
    const stored = cache.read(key);
    const known = stored && decoded(stored);
    if (known) return known;
    const made = await build(request);
    // `build` reads the files itself, and they may have changed since.
    if (!("failure" in made) && key === keyOf(request)) cache.write(key, serialize(made));
    return made;
  };
}
