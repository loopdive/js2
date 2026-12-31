// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9649) Folders this executable shares with its other calls. What is in them is run, so only this user may write there. */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, statSync } from "node:fs";

/** Names what this executable makes of `parts`: another version of it has another name for the same. */
export function executableKey(...parts: readonly unknown[]): string {
  const { size, mtimeMs } = statSync(process.execPath);
  return createHash("sha256")
    .update(JSON.stringify([process.execPath, size, mtimeMs, ...parts]))
    .digest("hex");
}

/** Makes `folder` if it is missing. */
export function privateFolder(folder: string): string {
  if (!process.getuid) throw new Error(`${folder} can be private on Linux and macOS only`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const found = lstatSync(folder);
  if (!found.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o077) !== 0)
    throw new Error(`${folder} is not private to this user`);
  return folder;
}
